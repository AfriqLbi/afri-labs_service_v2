import { IsString, IsNotEmpty } from 'class-validator';

export class CopyToStoreDto {
  @IsString()
  @IsNotEmpty()
  targetStoreId!: string;
}
