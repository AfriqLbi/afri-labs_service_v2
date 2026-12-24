/**
 * Jest manual mock for @nestjs/swagger.
 *
 * The swagger-ui-express package bundled inside @nestjs/swagger uses native
 * ESM which ts-jest cannot transform. This mock replaces all Swagger decorators
 * with no-ops so unit/property tests can import controllers that use Swagger
 * annotations without pulling in the browser bundle.
 *
 * Place: src/__mocks__/@nestjs/swagger.ts
 * Activated via Jest moduleNameMapper in package.json.
 */

const noop = () => (_target: unknown, _key?: unknown, _descriptor?: unknown): unknown =>
  _descriptor ?? _target;

const noopClass = () => (_target: unknown): void => void _target;

export const ApiTags = noopClass;
export const ApiOperation = noop;
export const ApiBearerAuth = noop;
export const ApiProperty = noop;
export const ApiPropertyOptional = noop;
export const ApiOkResponse = noop;
export const ApiCreatedResponse = noop;
export const ApiNoContentResponse = noop;
export const ApiAcceptedResponse = noop;
export const ApiQuery = noop;
export const ApiParam = noop;
export const ApiBody = noop;
export const ApiHeader = noop;
export const ApiResponse = noop;
export const ApiExtraModels = noop;
export const ApiHideProperty = noop;

export const SwaggerModule = {
  createDocument: () => ({}),
  setup: () => undefined,
};

export const DocumentBuilder = class {
  setTitle() { return this; }
  setDescription() { return this; }
  setVersion() { return this; }
  addBearerAuth() { return this; }
  addServer() { return this; }
  build() { return {}; }
};
