import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type CompanyDocument = Company & Document;

@Schema({ timestamps: true, collection: 'companies' })
export class Company {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true, unique: true, lowercase: true })
  slug!: string;

  @Prop({ required: true })
  baseCurrency!: string;

  @Prop()
  logoUrl?: string;

  @Prop({ type: String, enum: ['active', 'archived'], default: 'active', index: true })
  status!: string;
}

export const CompanySchema = SchemaFactory.createForClass(Company);
