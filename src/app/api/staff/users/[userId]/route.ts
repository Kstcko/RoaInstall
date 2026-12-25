// ไฟล์นี้แก้ไขบัญชีพนักงานรายคน เช่น ชื่อ บทบาท และสถานะการใช้งาน
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import {
  isAssignableAssistantRoleCode,
  isAssignableRoleCode,
  requirePermission,
} from "@/lib/permissions";
import { readJsonObject } from "@/lib/request";
import { writeAuditLog } from "@/lib/audit";
import { syncJobStatusFromItems } from "@/lib/job-status";
import { validateCsrfToken } from "@/lib/csrf";
import type { PoolConnection } from "mysql2/promise";
import {
  isActiveAssignmentUser,
  lockAssignmentUsersInOrder,
  saveItemAssignment,
} from "@/lib/item-assignments";

type RouteContext = { params: Promise<{ userId: string }> };

async function removeActiveItemAssignments(
  connection: PoolConnection,
  userId: string,
  actorId: string,
  removeMainAssignment: boolean,
  removeAssistantAssignment: boolean,
) {
  const conditions: string[] = [];
  const values: string[] = [];
  if (removeMainAssignment) {
    conditions.push("COALESCE(ia.main_assignee_id,i.assigned_user_id)=?");
    values.push(userId);
  }
  if (removeAssistantAssignment) {
    conditions.push("ia.assistant_assignee_id=?");
    values.push(userId);
  }
  if (!conditions.length) return;

  const assignmentFilter = `(${conditions.join(" OR ")})`;
  const [jobRows] = await connection.execute(
    `SELECT DISTINCT j.id
     FROM install_jobs j
     JOIN install_job_items i ON i.job_id=j.id
     LEFT JOIN item_assignments ia ON ia.item_id=i.id
     WHERE j.deleted_at IS NULL AND i.deleted_at IS NULL
       AND ${assignmentFilter}
     ORDER BY j.id`,
    values,
  );
  const jobIds = [...new Set((jobRows as { id: string }[]).map((job) => job.id.toLowerCase()))].sort();

  for (const jobId of jobIds) {
    const [lockedJobs] = await connection.execute(
      "SELECT id,status FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE",
      [jobId],
    );
    const job = (lockedJobs as { id: string; status: string }[])[0];
    if (!job) continue;

    const [itemRows] = await connection.execute(
      `SELECT i.id,i.serial_number AS serialNumber,
        COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
        ia.assistant_assignee_id AS assistantAssigneeId
       FROM install_job_items i
       LEFT JOIN item_assignments ia ON ia.item_id=i.id
       JOIN install_jobs j ON j.id=i.job_id
       WHERE i.job_id=? AND i.deleted_at IS NULL AND j.deleted_at IS NULL
         AND ${assignmentFilter}
       ORDER BY i.id FOR UPDATE`,
      [jobId, ...values],
    );
    for (const item of itemRows as {
      id: string;
      serialNumber: string;
      mainAssigneeId: string | null;
      assistantAssigneeId: string | null;
    }[]) {
      const mainAssigneeId = item.mainAssigneeId?.toLowerCase() ?? null;
      const assistantAssigneeId = item.assistantAssigneeId?.toLowerCase() ?? null;
      const removingMain = removeMainAssignment && mainAssigneeId === userId;
      const removingAssistant = removeAssistantAssignment && assistantAssigneeId === userId;
      if (!removingMain && !removingAssistant) continue;

      await saveItemAssignment(connection, item.id, item.serialNumber, {
        mainAssigneeId: removingMain ? null : item.mainAssigneeId,
        assistantAssigneeId: removingMain || removingAssistant ? null : item.assistantAssigneeId,
      }, actorId);
    }
    await syncJobStatusFromItems(connection, jobId, actorId);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    const actor = await getCurrentUser();
    if (!actor) return NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 });
    if (actor.role !== "admin") return NextResponse.json({ error: "เฉพาะผู้ดูแลระบบเท่านั้นที่จัดการบัญชีได้" }, { status: 403 });
    await requirePermission(actor.id, "users.manage");
    const { userId } = await context.params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)) {
      return NextResponse.json({ error: "รหัสบัญชีไม่ถูกต้อง" }, { status: 400 });
    }
    const body = await readJsonObject(request);
    if (!body || (body.active !== undefined && typeof body.active !== "boolean") ||
        (body.role !== undefined && typeof body.role !== "string") ||
        (body.displayName !== undefined && typeof body.displayName !== "string") ||
        (body.email !== undefined && typeof body.email !== "string") ||
        (body.phone !== undefined && typeof body.phone !== "string") ||
        (body.suspensionReason !== undefined && typeof body.suspensionReason !== "string")) {
      return NextResponse.json({ error: "ข้อมูลไม่ถูกต้อง" }, { status: 400 });
    }

    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }

    const active = body.active as boolean | undefined;
    const roleCode = body.role as string | undefined;
    const displayName = body.displayName === undefined ? undefined : (body.displayName as string).trim();
    const email = body.email === undefined ? undefined : (body.email as string).trim().toLowerCase();
    const phone = body.phone === undefined ? undefined : (body.phone as string).trim();
    const suspensionReason = body.suspensionReason === undefined ? null : (body.suspensionReason as string).trim();
    if (displayName !== undefined && (!displayName || displayName.length > 160)) return NextResponse.json({ error: "ชื่อที่แสดงไม่ถูกต้อง" }, { status: 400 });
    if (email !== undefined && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return NextResponse.json({ error: "อีเมลไม่ถูกต้อง" }, { status: 400 });
    if (phone !== undefined && (phone.length > 30 || !/^[0-9+(). -]*$/.test(phone))) return NextResponse.json({ error: "เบอร์โทรศัพท์ไม่ถูกต้อง" }, { status: 400 });
    if (suspensionReason && suspensionReason.length > 500) return NextResponse.json({ error: "เหตุผลการระงับยาวเกินไป" }, { status: 400 });
    if (active === undefined && roleCode === undefined && displayName === undefined && email === undefined && phone === undefined) {
      return NextResponse.json({ error: "ไม่มีข้อมูลที่ต้องการเปลี่ยน" }, { status: 400 });
    }
    if (userId === actor.id && (active === false || roleCode !== undefined)) {
      return NextResponse.json({ error: "ไม่สามารถปิดหรือเปลี่ยนบทบาทบัญชีที่กำลังใช้งานได้" }, { status: 409 });
    }

    const db = getDatabase();
    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();
      const needsAssignmentTransition = active === false || roleCode !== undefined;
      let replacementSupervisorIds: string[] = [];
      if (needsAssignmentTransition) {
        const [candidateRows] = await connection.execute(
          `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
           WHERE u.id<>? AND u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
             AND r.is_active=1 AND r.code='head_technician'
           ORDER BY u.id`,
          [userId],
        );
        replacementSupervisorIds = (candidateRows as { id: string }[]).map((candidate) => candidate.id.toLowerCase());
      }
      const lockedAssignmentUsers = await lockAssignmentUsersInOrder(
        connection,
        [userId, ...replacementSupervisorIds],
      );
      const lockedAccount = lockedAssignmentUsers.get(userId.toLowerCase());
      if (!lockedAccount) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบัญชีผู้ใช้" }, { status: 404 });
      }
      const [accountRows] = await connection.execute(
        `SELECT email
         FROM users WHERE id=? FOR UPDATE`,
        [userId],
      );
      const accountDetails = (accountRows as { email: string }[])[0];
      if (!accountDetails || lockedAccount.deletedAt) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบบัญชีผู้ใช้" }, { status: 404 });
      }
      const account = {
        roleId: lockedAccount.roleId,
        email: accountDetails.email,
        active: Number(lockedAccount.isActive),
        suspendedAt: lockedAccount.suspendedAt,
        deletedAt: lockedAccount.deletedAt,
      };
      const accountRole = lockedAccount.roleCode;
      if (!accountRole) {
        await connection.rollback();
        return NextResponse.json({ error: "บทบาทของบัญชีไม่ถูกต้อง" }, { status: 409 });
      }

      let nextRoleId = account.roleId;
      let nextRoleCode = accountRole;
      if (roleCode !== undefined) {
        const [roleRows] = await connection.execute("SELECT id,code FROM roles WHERE code=? AND is_active=1 LIMIT 1", [roleCode]);
        const role = (roleRows as { id: string; code: string }[])[0];
        if (!role) {
          await connection.rollback();
          return NextResponse.json({ error: "ไม่พบบทบาทที่ใช้งานได้" }, { status: 400 });
        }
        nextRoleId = role.id;
        nextRoleCode = role.code;
      }

      const leavingHeadTechnician = accountRole === "head_technician" &&
        (active === false || nextRoleId !== account.roleId);
      if (leavingHeadTechnician) {
        const [supervisedJobs] = await connection.execute(
          `SELECT id,job_number AS jobNumber
           FROM install_jobs WHERE supervisor_id=? AND deleted_at IS NULL
           ORDER BY id FOR UPDATE`,
          [userId],
        );
        const jobs = supervisedJobs as { id: string; jobNumber: string }[];
        if (jobs.length > 0) {
          const replacementSupervisor = replacementSupervisorIds
            .map((id) => lockedAssignmentUsers.get(id))
            .find((candidate) =>
              isActiveAssignmentUser(candidate) && candidate.roleCode === "head_technician",
            );
          if (!replacementSupervisor) {
            await connection.rollback();
            return NextResponse.json(
              { error: "ไม่พบหัวหน้าช่างที่ใช้งานได้เพื่อรับมอบหมาย SO ก่อนระงับหรือเปลี่ยนบทบาท" },
              { status: 409 },
            );
          }
          for (const job of jobs) {
            await connection.execute(
              "UPDATE install_jobs SET supervisor_id=?,updated_by=? WHERE id=?",
              [replacementSupervisor.id, actor.id, job.id],
            );
            await writeAuditLog(
              connection,
              actor.id,
              "job.supervisor_reassigned",
              "install_job",
              job.id,
              {
                jobNumber: job.jobNumber,
                oldSupervisorId: userId,
                newSupervisorId: replacementSupervisor.id,
              },
            );
          }
        }
      }

      const removeMainAssignment = isAssignableRoleCode(accountRole) &&
        (active === false || (roleCode !== undefined && !isAssignableRoleCode(nextRoleCode)));
      const removeAssistantAssignment = isAssignableAssistantRoleCode(accountRole) &&
        (active === false || (roleCode !== undefined && !isAssignableAssistantRoleCode(nextRoleCode)));
      if (removeMainAssignment || removeAssistantAssignment) {
        await removeActiveItemAssignments(
          connection,
          userId.toLowerCase(),
          actor.id,
          removeMainAssignment,
          removeAssistantAssignment,
        );
      }

      const currentlyActiveAdmin = account.active === 1 && !account.suspendedAt && !account.deletedAt;
      const demotingAdmin = accountRole === "admin" && currentlyActiveAdmin &&
        (active === false || nextRoleId !== account.roleId);
      if (demotingAdmin) {
        await connection.execute("SELECT id FROM roles WHERE code='admin' FOR UPDATE");
        const [adminRows] = await connection.execute(
          `SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id
           WHERE u.is_active=1 AND u.suspended_at IS NULL AND u.deleted_at IS NULL
             AND r.is_active=1 AND r.code='admin' FOR UPDATE`,
        );
        if ((adminRows as { id: string }[]).length <= 1) {
          await connection.rollback();
          return NextResponse.json({ error: "ต้องมีผู้ดูแลระบบที่ใช้งานได้อย่างน้อยหนึ่งบัญชี" }, { status: 409 });
        }
      }

      const assignments: string[] = [];
      const values: (string | number | boolean | null)[] = [];
      if (roleCode !== undefined) {
        assignments.push("role_id=?");
        values.push(nextRoleId);
      }
      if (active !== undefined) {
        assignments.push("is_active=?");
        values.push(active);
        if (active) {
          assignments.push("suspended_at=NULL", "suspended_by=NULL", "suspension_reason=NULL");
        } else {
          assignments.push("suspended_at=UTC_TIMESTAMP(3)", "suspended_by=?", "suspension_reason=?");
          values.push(actor.id, suspensionReason || null);
        }
      }
      if (displayName !== undefined) {
        assignments.push("display_name=?");
        values.push(displayName);
      }
      if (email !== undefined) {
        assignments.push("email=?");
        values.push(email);
        if (email !== account.email) assignments.push("email_verified_at=NULL");
      }
      if (phone !== undefined) {
        assignments.push("phone=?");
        values.push(phone || null);
      }
      values.push(userId);
      await connection.execute(`UPDATE users SET ${assignments.join(",")} WHERE id=?`, values);
      if (active === false || roleCode !== undefined) {
        await connection.execute("UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE user_id=? AND revoked_at IS NULL", [userId]);
      }
      await writeAuditLog(connection, actor.id, "user.updated", "user", userId, { changedFields: Object.keys(body).sort().join(",") });
      await connection.commit();
      return NextResponse.json({ ok: true });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ER_DUP_ENTRY") {
      return NextResponse.json({ error: "อีเมลนี้ถูกใช้งานแล้ว" }, { status: 409 });
    }
    const status = error instanceof Error && error.message === "FORBIDDEN" ? 403 : 503;
    return NextResponse.json({ error: status === 403 ? "ไม่มีสิทธิ์จัดการบัญชี" : "ไม่สามารถปรับปรุงบัญชีได้" }, { status });
  }
}
