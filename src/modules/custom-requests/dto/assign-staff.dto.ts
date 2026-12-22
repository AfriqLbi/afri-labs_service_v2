import { IsMongoId } from 'class-validator';

/**
 * DTO for assigning a staff member to a CustomRequest (Requirement 3.4).
 *
 * Requires store_manager or higher role (enforced in service).
 * Transitions the CustomRequest to `under_review` status.
 */
export class AssignStaffDto {
  @IsMongoId()
  staffId!: string;
}
