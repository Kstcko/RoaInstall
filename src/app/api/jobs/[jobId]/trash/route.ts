// ไฟล์นี้จัดการงานที่อยู่ในถังขยะ เช่น ลบ ลบถาวร และกู้คืนงาน
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { getDatabase } from "@/lib/db";
import { requirePermission } from "@/lib/permissions";
import { writeAuditLog } from "@/lib/audit";
import { validateCsrfToken } from "@/lib/csrf";

type RouteContext = { params: Promise<{ jobId: string }> };

async function getUser(permission: "jobs.delete" | "trash.restore" | "trash.permanent_delete") {
  const user = await getCurrentUser();
  if (!user) return { response: NextResponse.json({ error: "กรุณาเข้าสู่ระบบ" }, { status: 401 }) };
  await requirePermission(user.id, permission);
  return { user };
}

function failure(error: unknown) {
  if (error instanceof Error && error.message === "FORBIDDEN") {
    return NextResponse.json({ error: "ไม่มีสิทธิ์ทำรายการ" }, { status: 403 });
  }
  return NextResponse.json({ error: "ไม่สามารถทำรายการถังขยะได้" }, { status: 503 });
}

export async function POST(request: Request, context: RouteContext) {
  try {
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    const auth = await getUser("jobs.delete");
    if (auth.response) return auth.response;
    const { jobId } = await context.params;
    const connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        "UPDATE install_jobs SET deleted_at=UTC_TIMESTAMP(3),deleted_by_user_id=?,updated_by_user_id=? WHERE id=? AND deleted_at IS NULL",
        [auth.user.id, auth.user.id, jobId],
      );
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงานหรือรายการอยู่ในถังขยะแล้ว" }, { status: 404 });
      }
      await writeAuditLog(connection, auth.user.id, "job.trashed", "install_job", jobId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  try {
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    const auth = await getUser("trash.restore");
    if (auth.response) return auth.response;
    const { jobId } = await context.params;
    const connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      const [result] = await connection.execute(
        "UPDATE install_jobs SET deleted_at=NULL,deleted_by_user_id=NULL,updated_by_user_id=? WHERE id=? AND deleted_at IS NOT NULL",
        [auth.user.id, jobId],
      );
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงานในถังขยะ" }, { status: 404 });
      }
      await writeAuditLog(connection, auth.user.id, "job.restored", "install_job", jobId);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    if (!(await validateCsrfToken(request))) {
      return NextResponse.json({ error: "CSRF token ไม่ถูกต้องหรือขาดหายไป" }, { status: 403 });
    }
    const auth = await getUser("trash.permanent_delete");
    if (auth.response) return auth.response;
    const { jobId } = await context.params;
    const connection = await getDatabase().getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        `SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL
         AND deleted_at<=DATE_SUB(UTC_TIMESTAMP(3),INTERVAL 30 DAY) FOR UPDATE`,
        [jobId],
      );
      if (!(rows as { id: string }[]).length) {
        const [existing] = await connection.execute("SELECT id FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL", [jobId]);
        await connection.rollback();
        return (existing as { id: string }[]).length
          ? NextResponse.json({ error: "งานนี้ยังอยู่ในช่วงกู้คืน 30 วัน จึงยังลบถาวรไม่ได้" }, { status: 409 })
          : NextResponse.json({ error: "ไม่พบงานในถังขยะ" }, { status: 404 });
      }
      await writeAuditLog(connection, auth.user.id, "job.permanently_deleted", "install_job", jobId);
      const [result] = await connection.execute("DELETE FROM install_jobs WHERE id=? AND deleted_at IS NOT NULL", [jobId]);
      if ((result as { affectedRows: number }).affectedRows !== 1) {
        await connection.rollback();
        return NextResponse.json({ error: "ไม่พบงานในถังขยะ" }, { status: 404 });
      }
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      if (error && typeof error === "object" && "code" in error && error.code === "ER_ROW_IS_REFERENCED_2") {
        return NextResponse.json({ error: "ยังมีข้อมูลอื่นอ้างอิงงานนี้ จึงไม่สามารถลบถาวรได้" }, { status: 409 });
      }
      throw error;
    } finally {
      connection.release();
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}
