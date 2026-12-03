import {TALENT_FILE_BYTES} from '@/talent-pool/talent-file-limits';
import {
  BadRequestException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@/prisma/prisma.service";

export const INTAKE_MATERIAL_LIMIT = 2 * 1024 * 1024 * 1024;
export const INTAKE_BATCH_RESERVE = 40 * 1024 * 1024;
export async function requireMaterialSpace(
  tx: Prisma.TransactionClient,
  size: number,
) {
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended('recruitment-material-capacity',0))`;
  if ((await materialUsage(tx)).bytes + size > INTAKE_MATERIAL_LIMIT)
    throw new ServiceUnavailableException(
      "收件材料已达2GB保护上限，请核对清理或联系管理员",
    );
}
export async function materialUsage(
  db: Pick<Prisma.TransactionClient, "$queryRaw">,
) {
  const [row] = await db.$queryRaw<
    Array<{ bytes: bigint }>
  >`SELECT coalesce(sum(size),0)::bigint AS bytes FROM (
  SELECT object_key,max(size)::bigint AS size FROM (
   SELECT f.object_key,f.file_size::bigint AS size FROM recruitment_intake_files f JOIN recruitment_intakes i ON i.id=f.intake_id WHERE i.material_removed_at IS NULL
   UNION ALL SELECT object_key,file_size::bigint AS size FROM recruitment_material_objects WHERE removed_at IS NULL
  ) objects GROUP BY object_key
  UNION ALL SELECT 'body:'||id,octet_length(body_text)::bigint FROM recruitment_intakes WHERE body_text IS NOT NULL
 ) materials`;
  return { bytes: Number(row.bytes), limitBytes: INTAKE_MATERIAL_LIMIT };
}
export async function reserveIntakeObject(
  db: PrismaService,
  key: string,
  size: number,
  scopeKey?: string | null,
) {
  if (
    !key.startsWith("recruitment-intake/") ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > TALENT_FILE_BYTES
  )
    throw new BadRequestException("收件附件大小或来源无效");
  await db.$transaction(async (tx) => {
    await requireMaterialSpace(tx, size);
    await tx.recruitmentMaterialObject.create({
      data: { objectKey: key, fileSize: size, scopeKey: scopeKey ?? null },
    });
  });
}
