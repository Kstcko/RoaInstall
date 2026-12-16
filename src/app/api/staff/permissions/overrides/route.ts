import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { writeAuditLog } from "@/lib/audit";
import {
  isKnownPermissionCode,
  isPermissionOverrideAllowedForRole,
} from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { validateCsrfToken } from "@/lib/csrf";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const allowedCreateFields = new Set(["user_id", "permission_code", "allowed", "reason", "expires_at"]);
const allowedUpdateFields = new Set(["override_id", "allowed", "reason", "expires_at"]);

type OverrideRecord = {
  id: string;
  userId: string;
  permissionId: string;
  permissionCode: string;
  allowed: number;
  status: string;
  reason: string;
  requestedBy: string;
  reviewedBy: string | null;
  requestedAt: string;
  reviewedAt: string | null;
  expiresAt: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
};

class OverrideApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

function failure(error: unknown, fallback: string) {
  const status = error instanceof OverrideApiError ? error.status : 503;
  const message = error instanceof OverrideApiError ? error.message : fallback;
  return NextResponse.json({ error: message }, { status });
}

async function getAdmin() {
  const user = await getCurrentUser();
  if (!user) {
    return { response: NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 }) };
  }
  if (user.role !== "admin") {
    return { response: NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการ User Override ได้" }, { status: 403 }) };
  }
  return { user };
}

function normalizeExpiry(value: unknown): { valid: true; value: string | null } | { valid: false } {
  if (value === undefined || value === null || value === "") return { valid: true, value: null };
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return { valid: false };
  }
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.valueOf())) return { valid: false };
  return { valid: true, value: timestamp.toISOString().slice(0, 23).replace("T", " ") };
}

function normalizeReason(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const reason = value.trim();
  return reason.length > 0 && reason.length <= 500 ? reason : undefined;
}

async function assertFutureExpiry(
  connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>>,
  expiresAt: string | null,
) {
  if (expiresAt === null) return;
  const [rows] = await connection.execute("SELECT UTC_TIMESTAMP(3) AS databaseNow");
  const databaseNow = (rows as { databaseNow: string }[])[0]?.databaseNow;
  const nowMillis = databaseNow ? Date.parse(`${databaseNow.replace(" ", "T")}Z`) : Number.NaN;
  const expiryMillis = Date.parse(`${expiresAt.replace(" ", "T")}Z`);
  if (!Number.isFinite(nowMillis) || expiryMillis <= nowMillis) {
    throw new OverrideApiError(400, "วันหมดอายุต้องเป็นเวลาในอนาคต");
  }
}

async function lockTargetUser(
  connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>>,
  userId: string,
) {
  const [rows] = await connection.execute(
    `SELECT u.id,r.code AS role
     FROM users u JOIN roles r ON r.id=u.role_id
     WHERE u.id=? FOR UPDATE`,
    [userId],
  );
  const target = (rows as { id: string; role: string }[])[0];
  if (!target) throw new OverrideApiError(404, "ไม่พบบัญชีผู้ใช้");
  if (target.role === "admin") {
    throw new OverrideApiError(409, "ไม่สามารถกำหนด Override ให้บัญชี Admin ได้");
  }
  return target;
}

async function lockOverrideByUserAndPermission(
  connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>>,
  userId: string,
  permissionId: string,
) {
  const [rows] = await connection.execute(
    `SELECT o.id,o.user_id AS userId,o.permission_id AS permissionId,p.code AS permissionCode,
       o.allowed,o.status,o.reason,
       o.requested_by AS requestedBy,o.reviewed_by AS reviewedBy,o.requested_at AS requestedAt,
       o.reviewed_at AS reviewedAt,o.expires_at AS expiresAt,o.revoked_by AS revokedBy,o.revoked_at AS revokedAt
     FROM user_permission_overrides o JOIN permissions p ON p.id=o.permission_id
     WHERE o.user_id=? AND o.permission_id=? FOR UPDATE`,
    [userId, permissionId],
  );
  return (rows as OverrideRecord[])[0] ?? null;
}

async function lockOverrideById(
  connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>>,
  overrideId: string,
) {
  const [rows] = await connection.execute(
    `SELECT o.id,o.user_id AS userId,o.permission_id AS permissionId,p.code AS permissionCode,
       o.allowed,o.status,o.reason,o.requested_by AS requestedBy,o.reviewed_by AS reviewedBy,
       o.requested_at AS requestedAt,o.reviewed_at AS reviewedAt,o.expires_at AS expiresAt,
       o.revoked_by AS revokedBy,o.revoked_at AS revokedAt
     FROM user_permission_overrides o JOIN permissions p ON p.id=o.permission_id
     WHERE o.id=? FOR UPDATE`,
    [overrideId],
  );
  return (rows as OverrideRecord[])[0] ?? null;
}

async function withTransaction<T>(
  work: (connection: Awaited<ReturnType<ReturnType<typeof getDatabase>["getConnection"]>>) => Promise<T>,
): Promise<T> {
  const connection = await getDatabase().getConnection();
  let transactionStarted = false;
  try {
    await connection.beginTransaction();
    transactionStarted = true;
    const result = await work(connection);
    await connection.commit();
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error("[api/staff/permissions/overrides] rollback failed", {
          name: rollbackError instanceof Error ? rollbackError.name : "UnknownError",
        });
      }
    }
    throw error;
  } finally {
    connection.release();
  }
}

function snapshot(record: Partial<OverrideRecord> | null) {
  if (!record) return null;
  return JSON.stringify({
    allowed: record.allowed,
    status: record.status,
    reason: record.reason,
    requested_by: record.requestedBy,
    reviewed_by: record.reviewedBy,
    requested_at: record.requestedAt,
    reviewed_at: record.reviewedAt,
    expires_at: record.expiresAt,
    revoked_by: record.revokedBy,
    revoked_at: record.revokedAt,
  });
}

export async function GET(request: Request) {
  try {
    const auth = await getAdmin();
    if (auth.response) return auth.response;

    const userId = new URL(request.url).searchParams.get("user_id");
    if (userId && !uuidPattern.test(userId)) {
      return NextResponse.json({ error: "รหัสบัญชีไม่ถูกต้อง" }, { status: 400 });
    }
    const [rows] = await getDatabase().execute(
      `SELECT o.id,o.user_id AS userId,u.display_name AS userName,p.code AS permissionCode,
        o.allowed,o.status,o.reason,o.requested_by AS requestedBy,requester.display_name AS requestedByName,
        o.reviewed_by AS reviewedBy,reviewer.display_name AS reviewedByName,o.requested_at AS requestedAt,
        o.reviewed_at AS reviewedAt,o.expires_at AS expiresAt,o.revoked_by AS revokedBy,
        revoker.display_name AS revokedByName,o.revoked_at AS revokedAt
       FROM user_permission_overrides o
       JOIN users u ON u.id=o.user_id
       JOIN permissions p ON p.id=o.permission_id
       JOIN users requester ON requester.id=o.requested_by
       LEFT JOIN users reviewer ON reviewer.id=o.reviewed_by
       LEFT JOIN users revoker ON revoker.id=o.revoked_by
       ${userId ? "WHERE o.user_id=?" : ""}
       ORDER BY o.requested_at DESC,o.id DESC`,
      userId ? [userId] : [],
    );
    return NextResponse.json({ overrides: rows });
  } catch (error) {
    return failure(error, "ไม่สามารถโหลด User Override ได้");
  }
}

export async function POST(request: Request) {
  try {
    const auth = await getAdmin();
    if (auth.response) return auth.response;
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).some((key) => !allowedCreateFields.has(key)) ||
        typeof body.user_id !== "string" || !uuidPattern.test(body.user_id) ||
        typeof body.permission_code !== "string" || typeof body.allowed !== "boolean") {
      return NextResponse.json({ error: "ข้อมูล User Override ไม่ถูกต้อง" }, { status: 400 });
    }
    const reason = normalizeReason(body.reason);
    const expiry = normalizeExpiry(body.expires_at);
    if (!reason || !expiry.valid) {
      return NextResponse.json({ error: "กรุณาตรวจสอบเหตุผลและวันหมดอายุ" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const result = await withTransaction(async (connection) => {
      const target = await lockTargetUser(connection, body.user_id as string);
      const permissionCode = body.permission_code as string;
      if (!isKnownPermissionCode(permissionCode) ||
          !isPermissionOverrideAllowedForRole(target.role, permissionCode)) {
        throw new OverrideApiError(409, "Permission นี้ไม่อนุญาตสำหรับ Role ของบัญชี");
      }
      const [permissionRows] = await connection.execute(
        "SELECT id,code FROM permissions WHERE code=? LIMIT 1",
        [permissionCode],
      );
      const permission = (permissionRows as { id: string; code: string }[])[0];
      if (!permission) throw new OverrideApiError(404, "ไม่พบ Permission ในระบบ");
      await assertFutureExpiry(connection, expiry.value);

      const existing = await lockOverrideByUserAndPermission(connection, target.id, permission.id);
      const allowed = body.allowed ? 1 : 0;
      const next = {
        allowed,
        status: "approved",
        reason,
        requested_by: auth.user.id,
        reviewed_by: auth.user.id,
        expires_at: expiry.value,
        revoked_by: null,
        revoked_at: null,
      };
      let overrideId: string;
      if (existing) {
        overrideId = existing.id;
        await connection.execute(
          `UPDATE user_permission_overrides
           SET allowed=?,status='approved',reason=?,requested_by=?,reviewed_by=?,
             requested_at=UTC_TIMESTAMP(3),reviewed_at=UTC_TIMESTAMP(3),expires_at=?,
             revoked_by=NULL,revoked_at=NULL
           WHERE id=?`,
          [allowed, reason, auth.user.id, auth.user.id, expiry.value, overrideId],
        );
      } else {
        overrideId = randomUUID();
        await connection.execute(
          `INSERT INTO user_permission_overrides
           (id,user_id,permission_id,allowed,status,reason,requested_by,reviewed_by,
            requested_at,reviewed_at,expires_at,revoked_by,revoked_at)
           VALUES (?,?,?,?,'approved',?,?,?,UTC_TIMESTAMP(3),UTC_TIMESTAMP(3),?,NULL,NULL)`,
          [overrideId, target.id, permission.id, allowed, reason, auth.user.id, auth.user.id, expiry.value],
        );
      }
      await writeAuditLog(
        connection,
        auth.user.id,
        existing ? "user.permission_override_reactivated" : "user.permission_override_created",
        "user_permission_override",
        overrideId,
        {
          userId: target.id,
          permissionCode: permission.code,
          oldValue: snapshot(existing),
          newValue: JSON.stringify(next),
        },
      );
      return { id: overrideId, userId: target.id, permissionCode: permission.code, allowed, status: "approved" };
    });
    return NextResponse.json({ override: result }, { status: 201 });
  } catch (error) {
    return failure(error, "ไม่สามารถบันทึก User Override ได้");
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await getAdmin();
    if (auth.response) return auth.response;
    const body = await readJsonObject(request);
    const entries = body ? Object.entries(body) : [];
    if (!body || entries.length < 2 || entries.some(([key]) => !allowedUpdateFields.has(key)) ||
        typeof body.override_id !== "string" || !uuidPattern.test(body.override_id) ||
        (body.allowed !== undefined && typeof body.allowed !== "boolean")) {
      return NextResponse.json({ error: "ข้อมูล User Override ไม่ถูกต้อง" }, { status: 400 });
    }
    const overrideId = body.override_id;
    const reason = body.reason === undefined ? undefined : normalizeReason(body.reason);
    const expiry = body.expires_at === undefined ? undefined : normalizeExpiry(body.expires_at);
    if ((body.reason !== undefined && !reason) || (expiry && !expiry.valid)) {
      return NextResponse.json({ error: "กรุณาตรวจสอบเหตุผลและวันหมดอายุ" }, { status: 400 });
    }
    if (body.allowed === undefined && body.reason === undefined && body.expires_at === undefined) {
      return NextResponse.json({ error: "ไม่มีข้อมูลที่ต้องการแก้ไข" }, { status: 400 });
    }
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const result = await withTransaction(async (connection) => {
      const [ownerRows] = await connection.execute(
        "SELECT user_id AS userId FROM user_permission_overrides WHERE id=?",
        [overrideId],
      );
      const owner = (ownerRows as { userId: string }[])[0];
      if (!owner) throw new OverrideApiError(404, "ไม่พบ User Override");
      await lockTargetUser(connection, owner.userId);
      const existing = await lockOverrideById(connection, overrideId);
      if (!existing) throw new OverrideApiError(404, "ไม่พบ User Override");
      if (existing.revokedAt !== null) {
        throw new OverrideApiError(409, "ไม่สามารถแก้ไข Override ที่ถูกยกเลิกได้");
      }
      if (existing.status !== "approved") {
        throw new OverrideApiError(409, "สามารถแก้ไขได้เฉพาะ Override ที่อนุมัติแล้ว");
      }

      const [roleRows] = await connection.execute(
        "SELECT r.code AS role FROM users u JOIN roles r ON r.id=u.role_id WHERE u.id=?",
        [existing.userId],
      );
      const role = (roleRows as { role: string }[])[0]?.role;
      if (!role || !isKnownPermissionCode(existing.permissionCode) ||
          !isPermissionOverrideAllowedForRole(role, existing.permissionCode)) {
        throw new OverrideApiError(409, "Permission นี้ไม่อนุญาตสำหรับ Role ของบัญชี");
      }
      const nextExpiry = expiry ? expiry.value : existing.expiresAt;
      if (expiry) await assertFutureExpiry(connection, expiry.value);

      const nextAllowed = body.allowed === undefined ? Number(existing.allowed) : (body.allowed ? 1 : 0);
      const nextReason = reason === undefined ? existing.reason : reason;
      await connection.execute(
        `UPDATE user_permission_overrides
         SET allowed=?,reason=?,reviewed_by=?,reviewed_at=UTC_TIMESTAMP(3),expires_at=?
         WHERE id=? AND revoked_at IS NULL AND status='approved'`,
        [nextAllowed, nextReason, auth.user.id, nextExpiry, existing.id],
      );
      await writeAuditLog(
        connection,
        auth.user.id,
        "user.permission_override_updated",
        "user_permission_override",
        existing.id,
        {
          userId: existing.userId,
          permissionCode: existing.permissionCode,
          oldValue: snapshot(existing),
          newValue: JSON.stringify({
            allowed: nextAllowed,
            status: existing.status,
            reason: nextReason,
            reviewed_by: auth.user.id,
            expires_at: nextExpiry,
            revoked_at: null,
          }),
        },
      );
      return { id: existing.id, userId: existing.userId, permissionCode: existing.permissionCode, allowed: nextAllowed };
    });
    return NextResponse.json({ override: result });
  } catch (error) {
    return failure(error, "ไม่สามารถแก้ไข User Override ได้");
  }
}

export async function DELETE(request: Request) {
  try {
    const auth = await getAdmin();
    if (auth.response) return auth.response;
    const body = await readJsonObject(request);
    if (!body || Object.keys(body).some((key) => key !== "override_id") ||
        typeof body.override_id !== "string" || !uuidPattern.test(body.override_id)) {
      return NextResponse.json({ error: "รหัส User Override ไม่ถูกต้อง" }, { status: 400 });
    }
    const overrideId = body.override_id;
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const result = await withTransaction(async (connection) => {
      const [ownerRows] = await connection.execute(
        "SELECT user_id AS userId FROM user_permission_overrides WHERE id=?",
        [overrideId],
      );
      const owner = (ownerRows as { userId: string }[])[0];
      if (!owner) throw new OverrideApiError(404, "ไม่พบ User Override");
      await lockTargetUser(connection, owner.userId);
      const existing = await lockOverrideById(connection, overrideId);
      if (!existing) throw new OverrideApiError(404, "ไม่พบ User Override");
      if (existing.revokedAt !== null) throw new OverrideApiError(409, "User Override ถูกยกเลิกไปแล้ว");

      const [timeRows] = await connection.execute("SELECT UTC_TIMESTAMP(3) AS databaseNow");
      const revokedAt = (timeRows as { databaseNow: string }[])[0]?.databaseNow;
      if (typeof revokedAt !== "string") throw new Error("Database did not return the revocation timestamp");

      await connection.execute(
        `UPDATE user_permission_overrides
         SET revoked_by=?,revoked_at=?
         WHERE id=? AND revoked_at IS NULL`,
        [auth.user.id, revokedAt, existing.id],
      );
      await writeAuditLog(
        connection,
        auth.user.id,
        "user.permission_override_revoked",
        "user_permission_override",
        existing.id,
        {
          userId: existing.userId,
          permissionCode: existing.permissionCode,
          oldValue: snapshot(existing),
          newValue: JSON.stringify({
            allowed: existing.allowed,
            status: existing.status,
            reason: existing.reason,
            revoked_by: auth.user.id,
            revoked_at: revokedAt,
          }),
        },
      );
      return { id: existing.id, revoked: true };
    });
    return NextResponse.json({ override: result });
  } catch (error) {
    return failure(error, "ไม่สามารถยกเลิก User Override ได้");
  }
}
