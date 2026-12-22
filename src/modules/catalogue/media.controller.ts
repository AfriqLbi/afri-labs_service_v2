import { Controller, Post } from '@nestjs/common';
import { CloudinaryService, UploadSignaturePayload } from './cloudinary.service';
import { Roles } from '../../shared/decorators/roles.decorator';

@Controller('media')
export class MediaController {
  constructor(private readonly cloudinaryService: CloudinaryService) {}

  /**
   * Returns a short-lived signed upload signature so the client can upload
   * images directly to Cloudinary without exposing the API secret.
   *
   * @route POST /api/v1/media/upload-signature
   * @access store_manager | country_manager | super_admin
   */
  @Post('upload-signature')
  @Roles('super_admin', 'country_manager', 'store_manager')
  generateUploadSignature(): UploadSignaturePayload {
    return this.cloudinaryService.generateSignature();
  }
}
