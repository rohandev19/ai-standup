import { ArgumentsHost, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { GlobalExceptionFilter } from './global-exception.filter';

describe('GlobalExceptionFilter', () => {
  const statusFor = (exception: unknown) => {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    new GlobalExceptionFilter().catch(exception, {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ method: 'POST', url: '/standups' }),
      }),
    } as unknown as ArgumentsHost);
    return response.status.mock.calls[0][0] as number;
  };
  const databaseError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('refused', {
      code,
      clientVersion: 'test',
    });

  beforeEach(() => Logger.overrideLogger(false));

  it('answers 409 when the database refuses a duplicate', () => {
    expect(statusFor(databaseError('P2002'))).toBe(409);
  });

  it('answers 500 for other database errors', () => {
    expect(statusFor(databaseError('P2003'))).toBe(500);
  });
});
