import { randomUUID } from "node:crypto";
import type { PoolConnection } from "mysql2/promise";
import { writeAuditLog } from "./audit";

type JobStatus = "waiting" | "progress" | "done";

type StatusItem = {
  status: JobStatus;
  mainAssigneeId: string | null;
  assistantAssigneeId: string | null;
};

type JobStatusRow = {
  status: JobStatus;
  createdBy: string;
  supervisorId: string | null;
  jobNumber: string;
};

export function deriveJobStatus(statuses: readonly JobStatus[]): JobStatus {
  if (statuses.length === 0 || statuses.every((status) => status === "waiting")) return "waiting";
  if (statuses.every((status) => status === "done")) return "done";
  return "progress";
}

export async function syncJobStatusFromItems(
  connection: PoolConnection,
  jobId: string,
  actorId: string,
): Promise<JobStatus> {
  const [jobRows] = await connection.execute(
    `SELECT status,created_by AS createdBy,supervisor_id AS supervisorId,job_number AS jobNumber
     FROM install_jobs WHERE id=? AND deleted_at IS NULL FOR UPDATE`,
    [jobId],
  );
  const job = (jobRows as JobStatusRow[])[0];
  if (!job) throw new Error("JOB_NOT_FOUND");

  const [itemRows] = await connection.execute(
    `SELECT i.status,COALESCE(ia.main_assignee_id,i.assigned_user_id) AS mainAssigneeId,
       ia.assistant_assignee_id AS assistantAssigneeId
     FROM install_job_items i
     LEFT JOIN item_assignments ia ON ia.item_id=i.id
     WHERE i.job_id=? AND i.deleted_at IS NULL
     ORDER BY i.id FOR UPDATE`,
    [jobId],
  );
  const items = itemRows as StatusItem[];
  const nextStatus = deriveJobStatus(items.map((item) => item.status));
  if (job.status === nextStatus) return nextStatus;

  await connection.execute(
    "UPDATE install_jobs SET status=?,updated_by=? WHERE id=?",
    [nextStatus, actorId, jobId],
  );
  await connection.execute(
    "INSERT INTO job_status_logs (id,job_id,old_status,new_status,changed_by,job_number_snapshot) VALUES (?,?,?,?,?,?)",
    [randomUUID(), jobId, job.status, nextStatus, actorId, job.jobNumber],
  );

  const recipients = [...new Set([
    job.createdBy,
    job.supervisorId,
    ...items.flatMap((item) => [item.mainAssigneeId, item.assistantAssigneeId]),
  ].filter((recipient): recipient is string => Boolean(recipient) && recipient !== actorId))];
  for (const recipient of recipients) {
    await connection.execute(
      `INSERT INTO user_notifications
       (id,user_id,notification_type,title,message,reference_type,reference_id)
       VALUES (?,?,'job_status_changed',?,?,?,?)`,
      [randomUUID(), recipient, "สถานะงานมีการเปลี่ยนแปลง", `งาน ${job.jobNumber} เปลี่ยนเป็น ${nextStatus}`, "install_job", jobId],
    );
  }
  await writeAuditLog(connection, actorId, "job.status_changed", "install_job", jobId, {
    oldStatus: job.status,
    newStatus: nextStatus,
  });

  return nextStatus;
}
