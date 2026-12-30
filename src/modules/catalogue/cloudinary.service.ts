import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { v2 as cloudinary } from "cloudinary";
import { AppConfig } from "../../core/config/configuration";

export interface UploadSignaturePayload {
  signature: string;
  timestamp: number;
  cloudName: string;
  apiKey: string;
  folder: string;
  uploadPreset: string;
}

@Injectable()
export class CloudinaryService {
  private readonly cloudName: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly uploadPreset: string;
  private readonly defaultFolder: string;

  constructor(private readonly config: ConfigService<AppConfig, true>) {
    this.cloudName = this.config.get("cloudinary", { infer: true }).cloudName;
    this.apiKey = this.config.get("cloudinary", { infer: true }).apiKey;
    this.apiSecret = this.config.get("cloudinary", { infer: true }).apiSecret;
    this.uploadPreset =
      (process.env["CLOUDINARY_UPLOAD_PRESET"] as string | undefined) ?? "";
    this.defaultFolder =
      (process.env["CLOUDINARY_UPLOAD_FOLDER"] as string | undefined) ??
      "labiafrica/products";
  }

  generateSignature(folder?: string): UploadSignaturePayload {
    const timestamp = Math.round(Date.now() / 1000);
    const resolvedFolder = folder ?? this.defaultFolder;

    // Every parameter posted to Cloudinary (except file, api_key,
    // resource_type, cloud_name) must be included in the signature.
    // Include folder here so it matches what the browser will post.
    const params: Record<string, string | number> = {
      folder: resolvedFolder,
      timestamp,
    };
    if (this.uploadPreset) {
      params["upload_preset"] = this.uploadPreset;
    }

    const signature = cloudinary.utils.api_sign_request(params, this.apiSecret);

    return {
      signature,
      timestamp,
      cloudName: this.cloudName,
      apiKey: this.apiKey,
      folder: resolvedFolder,
      uploadPreset: this.uploadPreset,
    };
  }
}
