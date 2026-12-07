import { IsOptional, IsString, MaxLength } from 'class-validator';

export class ChangePasswordDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;
  @IsString()
  password!: string;

  @IsString()
  confirmPassword!: string;
}
