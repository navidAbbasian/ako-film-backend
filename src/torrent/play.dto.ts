import { IsInt, IsOptional, IsString, Min } from 'class-validator';

export class ResolveDto {
  @IsString()
  magnet: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  fileIdx?: number;
}
