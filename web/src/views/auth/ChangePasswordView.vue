<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth.store';

const auth = useAuthStore();
const router = useRouter();
const saving = ref(false);
const form = reactive({ currentPassword: '', password: '', confirmPassword: '' });
const errors = reactive({ currentPassword: '', password: '', confirmPassword: '', submit: '' });
const formalEmployee = computed(() => auth.user?.loginMode === 'formal' && auth.user.accountAccessState === 'enabled'
  && ['password', 'dingtalk'].includes(auth.user.authMethod ?? ''));
const requiresCurrentPassword = computed(() => auth.user?.authMethod === 'password');
const canSubmit = computed(() => formalEmployee.value && (requiresCurrentPassword.value || auth.user?.credentialSetupAllowed === true));

async function verifyWithDingTalk() {
  await router.push({ name: 'Login', query: { redirect: '/change-password', verify: 'account-security' } });
}

async function submit() {
  if (!canSubmit.value || saving.value) return;
  errors.currentPassword = requiresCurrentPassword.value && !form.currentPassword ? '请输入当前本人密码' : '';
  errors.password = form.password.length < 8 || form.password.length > 64 ? '密码须为 8—64 个字符'
    : /^0+$/.test(form.password) ? '不能使用全零密码' : '';
  errors.confirmPassword = form.password !== form.confirmPassword ? '两次输入的密码不一致' : '';
  errors.submit = '';
  if (errors.currentPassword || errors.password || errors.confirmPassword) return;
  saving.value = true;
  try {
    await auth.changePassword(form.password, form.confirmPassword, requiresCurrentPassword.value ? form.currentPassword : undefined);
    form.currentPassword = form.password = form.confirmPassword = '';
    ElMessage.success('本人密码已保存，当前登录已更新');
    await router.replace({ name: 'Dashboard' });
  } catch (cause) {
    const response = (cause as { response?: { data?: { message?: string | string[] } } }).response;
    const message = response?.data?.message;
    errors.submit = Array.isArray(message) ? message.join('；') : message || '密码未保存，请检查当前密码或重新钉钉验证后再试。';
    form.currentPassword = form.password = form.confirmPassword = '';
  } finally { saving.value = false; }
}
</script>

<template>
  <main class="account-security-page">
    <section class="account-security-card" aria-labelledby="account-security-title">
      <img src="/brand/logo-2025.png" alt="KAYFORD 孚德" class="logo" />
      <h1 id="account-security-title">账号安全</h1>
      <p class="account-identity">{{ auth.user?.name }}<span v-if="auth.user?.employeeNo">（{{ auth.user.employeeNo }}）</span></p>
      <el-alert v-if="auth.user?.loginMode === 'test'" type="warning" :closable="false" title="当前为测试登录">
        使用同一系统的数据，操作会保存。测试登录不能设置或修改本人密码。请联系账号管理员正式开通，再用本人钉钉登录。
      </el-alert>
      <el-alert v-else-if="auth.user?.authMethod === 'service'" type="info" :closable="false" title="独立应急管理员账号">
        此账号使用独立凭据管理，不在员工本人密码流程中办理。
      </el-alert>
      <template v-else>
        <p>本人密码：{{ auth.user?.personalPasswordConfigured ? '已设置' : '未设置' }}。设置或重设需在本人钉钉验证后 5 分钟内完成。</p>
        <el-alert v-if="!canSubmit" type="info" :closable="false" title="请先重新完成本人钉钉验证" />
        <el-form v-if="canSubmit" label-position="top" aria-label="本人密码" @submit.prevent="submit">
          <el-form-item v-if="requiresCurrentPassword" label="当前本人密码" :error="errors.currentPassword">
            <el-input v-model="form.currentPassword" type="password" autocomplete="current-password" show-password :disabled="saving" />
          </el-form-item>
          <el-form-item label="新密码" :error="errors.password">
            <el-input v-model="form.password" type="password" :minlength="8" :maxlength="64" placeholder="8—64 个字符" autocomplete="new-password" show-password :disabled="saving" />
          </el-form-item>
          <el-form-item label="再次输入新密码" :error="errors.confirmPassword">
            <el-input v-model="form.confirmPassword" type="password" :maxlength="64" autocomplete="new-password" show-password :disabled="saving" />
          </el-form-item>
          <p v-if="errors.submit" class="form-error" role="alert">{{ errors.submit }}</p>
          <el-button type="primary" native-type="submit" :loading="saving">保存本人密码</el-button>
        </el-form>
        <el-button :disabled="saving" class="verify-button" @click="verifyWithDingTalk">{{ requiresCurrentPassword ? '忘记当前密码？用本人钉钉重设' : '重新钉钉验证' }}</el-button>
      </template>
      <el-button link class="back-button" :disabled="saving" @click="router.replace({ name: 'Dashboard' })">返回工作台</el-button>
    </section>
  </main>
</template>

<style scoped>
.account-security-page { min-height: 100dvh; display: grid; place-items: center; padding: 24px; background: var(--app-bg, #f4f7fb); }
.account-security-card { width: min(460px, 100%); padding: 32px; border-radius: 12px; background: var(--el-bg-color); border: 1px solid var(--el-border-color-light); }
.logo { width: 138px; margin-bottom: 24px; }
h1 { margin: 0 0 10px; font-size: 24px; }
p { margin: 16px 0; color: var(--el-text-color-regular); line-height: 1.7; }
.account-identity { margin: 0 0 20px; }
.verify-button, .back-button { margin: 18px 0 0; }
.form-error { color: var(--el-color-danger); }
.el-alert { margin-bottom: 18px; }
@media (max-width: 480px) { .account-security-page { padding: 12px; } .account-security-card { padding: 24px 18px; } }
</style>
