import 'reflect-metadata';
import { validate } from 'class-validator';
import { IsMinorUnit } from './is-minor-unit.decorator';

class TestDto {
  @IsMinorUnit()
  price!: unknown;
}

describe('@IsMinorUnit()', () => {
  async function validatePrice(value: unknown) {
    const dto = new TestDto();
    dto.price = value;
    return validate(dto);
  }

  it('passes for zero', async () => expect((await validatePrice(0)).length).toBe(0));
  it('passes for positive integer', async () => expect((await validatePrice(100000)).length).toBe(0));
  it('fails for negative integer', async () => expect((await validatePrice(-1)).length).toBeGreaterThan(0));
  it('fails for float', async () => expect((await validatePrice(10.5)).length).toBeGreaterThan(0));
  it('fails for string', async () => expect((await validatePrice('100')).length).toBeGreaterThan(0));
  it('fails for null', async () => expect((await validatePrice(null)).length).toBeGreaterThan(0));
});
