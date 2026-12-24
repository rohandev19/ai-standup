import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../common/redis/redis.service';

export class CircuitBreakerOpenException extends Error {
  constructor() {
    super('Circuit Breaker is OPEN. Downstream API is unreachable.');
    this.name = 'CircuitBreakerOpenException';
  }
}

@Injectable()
export class CircuitBreakerService {
  private readonly logger = new Logger(CircuitBreakerService.name);

  private readonly FAILURE_THRESHOLD = 5;
  private readonly WINDOW_MS = 10 * 60 * 1000; // 10 minutes
  private readonly COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes

  constructor(private readonly redis: RedisService) {}

  async execute<T>(serviceName: string, action: () => Promise<T>): Promise<T> {
    const openKey = `circuit_breaker:${serviceName}:open`;
    const failuresKey = `circuit_breaker:${serviceName}:failures`;

    if (await this.redis.get(openKey)) {
      throw new CircuitBreakerOpenException();
    }

    try {
      const result = await action();
      await this.redis.del(failuresKey);
      return result;
    } catch (error) {
      const failures = (await this.redis.incr(failuresKey)) as number;
      if (failures === 1) {
        await this.redis.pexpire(failuresKey, this.WINDOW_MS);
      }
      // The cooldown ends by itself when this key expires. The count is kept,
      // so the first failure after the cooldown opens the circuit again.
      if (failures >= this.FAILURE_THRESHOLD) {
        await this.redis.set(openKey, '1', 'PX', this.COOLDOWN_MS);
        this.logger.warn(`Circuit Breaker for ${serviceName} is OPEN.`);
      }
      throw error;
    }
  }
}
