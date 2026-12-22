import { registerDecorator, ValidationOptions, ValidationArguments } from 'class-validator';

/**
 * Validates that a value is a non-negative integer (suitable for minor-unit monetary values).
 *
 * Usage: apply @IsMinorUnit() to any DTO property that holds a monetary amount in minor units
 * (e.g. kobo for NGN, pence for GBP, cents for USD/CAD/EUR). The decorator is exported from
 * src/shared/decorators/index.ts and can be imported as:
 *
 *   import { IsMinorUnit } from 'src/shared/decorators';
 */
export function IsMinorUnit(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isMinorUnit',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a non-negative integer (minor currency units)`,
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, _args: ValidationArguments): boolean {
          return Number.isInteger(value) && (value as number) >= 0;
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} must be a non-negative integer (minor currency units)`;
        },
      },
    });
  };
}
