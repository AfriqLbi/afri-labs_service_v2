import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema } from "mongoose";

export type UserDocument = User & Document;

export const ROLE_VALUES = [
  "super_admin",
  "country_manager",
  "store_manager",
  "store_staff",
  "finance",
  "tailor",
  "customer",
] as const;

export type RoleValue = (typeof ROLE_VALUES)[number];

export const SCOPE_TYPE_VALUES = ["company", "country", "store"] as const;
export type ScopeTypeValue = (typeof SCOPE_TYPE_VALUES)[number];

export interface UserRole {
  role: RoleValue;
  scopeType: ScopeTypeValue;
  scopeId?: string | null;
}

export interface RefreshTokenEntry {
  tokenHash: string;
  expiresAt: Date;
}

@Schema({ timestamps: true, collection: "users" })
export class User {
  @Prop({ required: true, unique: true, lowercase: true, index: true })
  email!: string;

  @Prop({ required: true, select: false })
  passwordHash!: string;

  @Prop({ required: true })
  firstName!: string;

  @Prop({ required: true })
  lastName!: string;

  @Prop({
    type: [
      {
        role: {
          type: String,
          enum: ROLE_VALUES,
          required: true,
        },
        scopeType: {
          type: String,
          enum: SCOPE_TYPE_VALUES,
          required: true,
        },
        scopeId: {
          type: MongooseSchema.Types.Mixed,
          required: false,
          default: null,
        },
      },
    ],
    default: [],
  })
  roles!: UserRole[];

  @Prop({ type: String, select: false, default: null })
  totpSecret!: string | null;

  @Prop({ default: false })
  totpEnabled!: boolean;

  @Prop({
    type: [
      {
        // tokenHash must NOT have select:false here — the outer select:false on
        // refreshTokens already hides the whole array by default. Adding it on
        // the nested field means .select("+refreshTokens") still returns
        // tokenHash as undefined, breaking bcrypt.compare.
        tokenHash: { type: String },
        expiresAt: { type: Date },
      },
    ],
    default: [],
    select: false,
  })
  refreshTokens!: RefreshTokenEntry[];

  @Prop({
    type: String,
    enum: ["active", "disabled"],
    default: "active",
    index: true,
  })
  status!: "active" | "disabled";

  /**
   * Wholesale customer flag – grants access to wholesale pricing.
   * Requirements: 47.1
   */
  @Prop({ type: Boolean, default: false })
  isWholesale!: boolean;

  /** Referral: owning ReferralCode owner for this user (Requirement 46.2). */
  @Prop({ type: MongooseSchema.Types.ObjectId, default: null })
  referredBy!: MongooseSchema.Types.ObjectId | null;
}

export const UserSchema = SchemaFactory.createForClass(User);

// Pre-save hook: clear all refresh tokens when a user is disabled
UserSchema.pre("save", function (next) {
  if (this.isModified("status") && this.status === "disabled") {
    this.refreshTokens = [];
  }
  next();
});
