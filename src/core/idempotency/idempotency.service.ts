import { Injectable, ConflictException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as crypto from 'crypto';
import {
  IdempotencyRecord,
  IdempotencyRecordDocument,
} from './schemas/idempotency-record.schema';
import { ErrorCode } from '../../shared/types/error-codes';

const TTL_HOURS = 24;

@Injectable()
export class IdempotencyService {
  constructor(
    @InjectModel(IdempotencyRecord.name)
    private readonly model: Model<IdempotencyRecordDocument>,
  ) {}

  async findByKey(key: string): Promise<IdempotencyRecord | null> {
    return this.model.findOne({ key }).exec();
  }

  async markInFlight(key: string): Promise<void> {
    const expiresAt = new Date(Date.now() + TTL_HOURS * 60 * 60 * 1000);
    try {
      await this.model.create({
        key,
        statusCode: 0, // sentinel: in-flight
        bodyHash: '',
        body: {},
        expiresAt,
      });
    } catch (err: unknown) {
      if (
        err !== null &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: number }).code === 11000
      ) {
        throw new ConflictException({
          code: ErrorCode.IDEMPOTENCY_CONFLICT,
          message: 'A request with this Idempotency-Key is already in progress',
        });
      }
      throw err;
    }
  }

  async complete(
    key: string,
    statusCode: number,
    body: Record<string, unknown>,
  ): Promise<void> {
    const bodyHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
    await this.model.updateOne(
      { key },
      { $set: { statusCode, bodyHash, body } },
    );
  }
}
