import { SetMetadata } from '@nestjs/common';
export const FORMAL_LOGIN_KEY = 'formal-login-required';
export const FormalLoginRequired = () => SetMetadata(FORMAL_LOGIN_KEY, true);
