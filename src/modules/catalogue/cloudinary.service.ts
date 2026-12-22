import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import { AppConfig } from '../../core/config/configuration';

export interface UploadSignaturePayload {
  signature: string;
  timestamp: number;
  cloudName: string;
  apiKey: string;
  uploadPreset: string;
}

@Injectable()
export class CloudinaryService {
  private readonly cloudName: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly uploadPreset: string;

  constructor(private readonly config: ConfigService<AppConfig, true>) {
    this.cloudName = this.config.get('cloudinary', { infer: true }).cloudName;
    this.apiKey = this.config.get('cloudinary', { infer: true }).apiKey;
    this.apiSecret = this.config.get('cloudinary', { infer: true }).apiSecret;
    // Optional preset — falls back to empty string if not set
    this.uploadPreset =
      (process.env['CLOUDINARY_UPLOAD_PRESET'] as string | undefined) ?? '';
  }

  generateSignature(): UploadSignaturePayload {
    const timestamp = Math.round(Date.now() / 1000);

    const params: Record<string, string | number> = { timestamp };
    if (this.uploadPreset) {
      params['upload_preset'] = this.uploadPreset;
    }

    const signature = cloudinary.utils.api_sign_request(params, this.apiSecret);

    return {
      signature,
      timestamp,
      cloudName: this.cloudName,
      apiKey: this.apiKey,
      uploadPreset: this.uploadPreset,
    };
  }
}
