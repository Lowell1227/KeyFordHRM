import { BadRequestException, UnauthorizedException } from '@nestjs/common';

export type AccountAccessState = 'pending' | 'enabled' | 'paused';
export type LoginMode = 'test' | 'formal';
export type AuthMethod = 'test_password' | 'password' | 'dingtalk' | 'service' | 'preview';
export interface CredentialProof { loginMode?: string; authMethod?: string; authenticatedAt?: number }

export function accountLoginMode(user: { accountType: string; accountAccessState: string }, password: string): LoginMode {
  if (user.accountType === 'service') return 'formal';
  if (user.accountAccessState !== 'enabled') {
    if (password === '0000') return 'test';
  } else if (!/^0+$/.test(password)) return 'formal';
  throw new UnauthorizedException('工号或密码错误');
}

export function canManageEmployeeAccounts(subject: { sysRole: string; hrCapabilities?: readonly string[]; loginMode?: string }): boolean {
  if (subject.loginMode !== 'formal') return false;
  return subject.sysRole === 'system_admin' || (['hr', 'hr_user'].includes(subject.sysRole)
    && Boolean(subject.hrCapabilities?.includes('employee_account_manage')));
}

export function canUseCredentialProof(proof: CredentialProof, now = Date.now()): boolean {
  return proof.loginMode === 'formal' && proof.authMethod === 'dingtalk'
    && Number.isSafeInteger(proof.authenticatedAt) && now >= proof.authenticatedAt!
    && now - proof.authenticatedAt! <= 5 * 60_000;
}

export function validatePersonalPassword(password: string, confirmation: string) {
  if (password !== confirmation) throw new BadRequestException('两次输入的密码不一致');
  if (password.length < 8 || password.length > 64 || !password.trim() || /^0+$/.test(password)) {
    throw new BadRequestException('个人密码须为8至64个字符，不能使用全零密码');
  }
}
