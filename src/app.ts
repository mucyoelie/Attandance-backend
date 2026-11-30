import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import { AppError, errorHandler, notFoundHandler } from './middleware/error';
import authRoutes from './routes/auth';
import studentRoutes from './routes/students';
import teacherRoutes from './routes/teachers';
import academicYearRoutes from './routes/academicYears';
import subjectRoutes from './routes/subjects';
import classRoutes from './routes/classes';
import sessionRoutes from './routes/sessions';
import attendanceRoutes from './routes/attendance';
import reportRoutes from './routes/reports';
import notificationRoutes from './routes/notifications';
import settingsRoutes from './routes/settings';
import auditRoutes from './routes/audit';
import dashboardRoutes from './routes/dashboard';
import assignmentRoutes from './routes/assignments';

export const createApp = () => {
  const app = express();
  app.disable('x-powered-by');

  app.use(
    cors({
      origin(origin, callback) {
        // Native apps and same-origin tools send no Origin header.
        if (!origin) return callback(null, true);
        const isLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
        if (isLoopback || env.corsOrigins.includes(origin)) return callback(null, true);
        return callback(new AppError(403, 'Origin not allowed.', 'CORS_FORBIDDEN'));
      },
    }),
  );
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'attendease-api', time: new Date().toISOString() });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/students', studentRoutes);
  app.use('/api/teachers', teacherRoutes);
  app.use('/api/academic-years', academicYearRoutes);
  app.use('/api/subjects', subjectRoutes);
  app.use('/api/classes', classRoutes);
  app.use('/api/sessions', sessionRoutes);
  app.use('/api/attendance', attendanceRoutes);
  app.use('/api/reports', reportRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api/audit-logs', auditRoutes);
  app.use('/api/dashboard', dashboardRoutes);
  app.use('/api/assignments', assignmentRoutes);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};
