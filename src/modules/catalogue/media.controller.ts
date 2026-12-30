import { Controller, Post, Query } from "@nestjs/common";
import {
  CloudinaryService,
  UploadSignaturePayload,
} from "./cloudinary.service";
import { Roles } from "../../shared/decorators/roles.decorator";

@Controller("media")
export class MediaController {
  constructor(private readonly cloudinaryService: CloudinaryService) {}

  /**
   * Returns a short-lived signed upload signature so the client can upload
   * images directly to Cloudinary without exposing the API secret.
   *
   * The optional `folder` query param allows callers to target a specific
   * Cloudinary folder. It defaults to the CLOUDINARY_UPLOAD_FOLDER env var
   * (or "labiafrica/products"). The folder is included in the signature so
   * Cloudinary's HMAC validation passes.
   *
   * @route POST /api/v1/media/upload-signature
   * @access store_manager | country_manager | super_admin
   */
  @Post("upload-signature")
  @Roles("super_admin", "country_manager", "store_manager")
  generateUploadSignature(
    @Query("folder") folder?: string,
  ): UploadSignaturePayload {
    return this.cloudinaryService.generateSignature(folder);
  }
}
