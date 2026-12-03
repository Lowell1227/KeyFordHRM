import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
export class SaveMailboxAutomationDto {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsBoolean() readEnabled!: boolean;
  @IsBoolean() cleanupEnabled!: boolean;
  @IsOptional() @IsString() @MaxLength(2000) previewToken?: string;
}
