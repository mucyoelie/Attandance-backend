import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { AppError } from './error';

export type Role = 'ADMIN' | 'TEACHER' | 'STUDENT';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  studentId?: string;
  teacherId?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      tokenId?: string;
    }
  }
}

interface TokenPayload {
  sub: string;
  role: Role;
  jti?: string;
}

export const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const header = req.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw new AppError(401, 'Authentication required.', 'UNAUTHENTICATED');
    }

    let payload: TokenPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret) as TokenPayload;
    } catch {
      throw new AppError(401, 'Your session is invalid or has expired.', 'INVALID_TOKEN');
    }

    if (payload.jti) {
      const revoked = await prisma.revokedToken.findUnique({ where: { jti: payload.jti } });
      if (revoked) {
        throw new AppError(401, 'This session has been signed out.', 'INVALID_TOKEN');
      }
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      include: { student: { select: { id: true } }, teacher: { select: { id: true } } },
    });

    if (!user || user.status !== 'ACTIVE') {
      throw new AppError(401, 'Account is not active.', 'ACCOUNT_INACTIVE');
    }

    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role as Role,
      studentId: user.student?.id,
      teacherId: user.teacher?.id,
    };
    req.tokenId = payload.jti;
    next();
  } catch (error) {
    next(error);
  }
};

export const requireRole =
  (...roles: Role[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(new AppError(401, 'Authentication required.', 'UNAUTHENTICATED'));
    if (!roles.includes(req.user.role)) {
      return next(new AppError(403, 'You do not have permission to perform this action.', 'FORBIDDEN'));
    }
    return next();
  };
