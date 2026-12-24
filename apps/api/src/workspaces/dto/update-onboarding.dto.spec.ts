import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateOnboardingDto } from './update-onboarding.dto';

describe('UpdateOnboardingDto', () => {
  const errorsFor = async (body: object) =>
    (await validate(plainToInstance(UpdateOnboardingDto, body))).map(
      (error) => error.property,
    );

  it.each(['Asia/Jakarta', 'America/New_York', 'UTC'])(
    'accepts %s',
    async (timezone) => {
      await expect(errorsFor({ timezone })).resolves.toEqual([]);
    },
  );

  // Luxon cannot use these, and the dashboard then fails for the whole team
  it.each(['WIB', 'Jakarta', ''])(
    'refuses time zone "%s"',
    async (timezone) => {
      await expect(errorsFor({ timezone })).resolves.toEqual(['timezone']);
    },
  );

  it('refuses a week without working days', async () => {
    await expect(errorsFor({ workingDays: [] })).resolves.toEqual([
      'workingDays',
    ]);
  });
});
