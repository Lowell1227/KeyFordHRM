const offFlags = ['DINGTALK_NOTIFICATION_ENABLED', 'DINGTALK_INTERVIEW_CALENDAR_ENABLED',
  'DINGTALK_BOT_STREAM_ENABLED', 'ARCHIVE_ASSISTANT_PILOT_ENABLED'];

function assertPreviewEnvironment(env) {
  const db = new URL(env.DATABASE_URL);
  const redis = new URL(env.REDIS_URL);
  const namespace = env.HRM_PREVIEW_NAMESPACE ?? '';
  if (namespace && !/^[a-z][a-z0-9]{0,23}$/.test(namespace)) throw new Error('Invalid task preview namespace');
  const database = namespace ? `hrm_preview_${namespace}` : 'hrm_preview';
  if (env.HRM_PREVIEW !== 'true' || env.NODE_ENV !== 'development'
    || db.protocol !== 'postgresql:' || db.hostname !== 'postgres' || db.port !== '5432'
    || db.pathname !== `/${database}` || db.username !== database || db.search || db.hash
    || redis.protocol !== 'redis:' || redis.hostname !== 'redis' || redis.port !== '6379'
    || redis.pathname !== (namespace ? '/10' : '/9') || redis.search || redis.hash
    || env.MINIO_ENDPOINT !== 'minio' || env.MINIO_PORT !== '9000' || env.MINIO_USE_SSL !== 'false'
    || env.MINIO_BUCKET !== (namespace ? `hrm-preview-${namespace}` : 'hrm-preview') || env.ENABLE_TEST_QUICK_LOGIN !== 'true'
    || !/^[a-f0-9]{64}$/.test(env.JWT_SECRET ?? '')
    || !/^[a-f0-9]{64}$/.test(env.EMPLOYEE_ARCHIVE_ENCRYPTION_KEY ?? '')
    || offFlags.some((key) => env[key] !== 'false')
    || Object.entries(env).some(([key, value]) => /DINGTALK_.*(SECRET|APP_KEY|CORP_ID|AGENT_ID)$/.test(key) && value)) {
    throw new Error('Refusing non-isolated preview configuration');
  }
}

module.exports = { assertPreviewEnvironment, offFlags };

if (require.main === module) {
  try {
    assertPreviewEnvironment(process.env);
  } catch {
    console.error('Preview isolation guard refused startup before migrations.');
    process.exitCode = 1;
  }
}
