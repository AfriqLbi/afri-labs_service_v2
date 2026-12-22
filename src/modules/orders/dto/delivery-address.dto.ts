import { IsString, IsOptional } from 'class-validator';

export class DeliveryAddressDto {
  @IsString()
  recipientName!: string;

  @IsString()
  line1!: string;

  @IsOptional()
  @IsString()
  line2?: string;

  @IsString()
  city!: string;

  @IsString()
  state!: string;

  @IsString()
  country!: string;

  @IsString()
  postalCode!: string;

  @IsString()
  phone!: string;
}
