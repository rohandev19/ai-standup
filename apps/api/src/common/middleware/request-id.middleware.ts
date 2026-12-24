import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const headerName = 'x-request-id';
    const requestId = req.headers[headerName] || randomUUID();
    req.headers[headerName] = requestId;
    // We attach it directly to req for easy access
    (req as any).id = requestId;
    res.setHeader(headerName, requestId);
    next();
  }
}
