import { z } from 'zod';

const isoDate = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), 'Enter a valid date or ISO timestamp');

const password = z.string().min(8, 'Password must be at least 8 characters');

const attendanceStatus = z.enum(['PRESENT', 'ABSENT', 'LATE', 'EXCUSED']);

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

export const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  password,
  role: z.enum(['STUDENT', 'TEACHER']),
  academicYearId: z.string().min(1, 'Academic year is required').optional(),
  classId: z.string().min(1, 'Class is required').optional(),
}).superRefine((data, ctx) => {
  if (data.role !== 'STUDENT') return;
  if (!data.academicYearId) {
    ctx.addIssue({
      code: 'custom',
      path: ['academicYearId'],
      message: 'Academic year is required',
    });
  }
  if (!data.classId) {
    ctx.addIssue({
      code: 'custom',
      path: ['classId'],
      message: 'Class is required',
    });
  }
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(10, 'Reset token is required'),
  password,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: password,
});

export const createStudentSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  phone: z.string().trim().max(30).optional().nullable(),
  studentNumber: z.string().trim().min(2).max(30).optional(),
  enrollmentDate: isoDate.optional(),
  classId: z.string().min(1).optional(),
  password: password.optional(),
});

export const updateStudentSchema = z
  .object({
    fullName: z.string().trim().min(2).optional(),
    email: z.string().trim().toLowerCase().email().optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
    enrollmentDate: isoDate.optional(),
  })
  .refine((data) => Object.keys(data).length > 0, 'Provide at least one field to update');

export const createTeacherSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required'),
  email: z.string().trim().toLowerCase().email('Enter a valid email address'),
  phone: z.string().trim().max(30).optional().nullable(),
  staffNumber: z.string().trim().min(2).max(30).optional(),
  password: password.optional(),
});

export const updateTeacherSchema = z
  .object({
    fullName: z.string().trim().min(2).optional(),
    email: z.string().trim().toLowerCase().email().optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, 'Provide at least one field to update');

export const createAcademicYearSchema = z
  .object({
    name: z.string().trim().min(2, 'Name is required'),
    startDate: isoDate,
    endDate: isoDate,
    isActive: z.boolean().optional(),
  })
  .refine((data) => new Date(data.startDate) < new Date(data.endDate), {
    message: 'End date must be after the start date',
    path: ['endDate'],
  });

export const createSubjectSchema = z.object({
  code: z.string().trim().min(2).max(20),
  name: z.string().trim().min(2, 'Name is required'),
  description: z.string().trim().max(500).optional().nullable(),
});

export const createClassSchema = z.object({
  name: z.string().trim().min(2, 'Name is required'),
  academicYearId: z.string().min(1, 'Academic year is required'),
});

export const updateClassSchema = z.object({
  name: z.string().trim().min(2).optional(),
  status: z.enum(['ACTIVE', 'ARCHIVED']).optional(),
});

export const enrollStudentsSchema = z.object({
  studentIds: z.array(z.string().min(1)).min(1, 'Select at least one student'),
  startDate: isoDate.optional(),
});

export const assignTeacherSchema = z.object({
  teacherId: z.string().min(1, 'Teacher is required'),
  subjectId: z.string().min(1, 'Subject is required'),
});

export const createSessionSchema = z
  .object({
    classId: z.string().min(1, 'Class is required'),
    subjectId: z.string().min(1, 'Subject is required'),
    teacherId: z.string().min(1).optional(),
    title: z.string().trim().max(120).optional().nullable(),
    startsAt: isoDate,
    endsAt: isoDate,
  })
  .refine((data) => new Date(data.startsAt) < new Date(data.endsAt), {
    message: 'Session end time must be after the start time',
    path: ['endsAt'],
  });

export const submitAttendanceSchema = z.object({
  sessionId: z.string().min(1, 'Session is required'),
  records: z
    .array(
      z.object({
        studentId: z.string().min(1),
        status: attendanceStatus,
        remarks: z.string().trim().max(300).optional().nullable(),
      }),
    )
    .min(1, 'Mark at least one student'),
});

export const correctAttendanceSchema = z.object({
  status: attendanceStatus,
  remarks: z.string().trim().max(300).optional().nullable(),
  reason: z.string().trim().min(5, 'Explain why this record is being corrected'),
});

export const backfillAttendanceSchema = z.object({
  studentId: z.string().min(1, 'Student is required'),
  status: attendanceStatus,
  remarks: z.string().trim().max(300).optional().nullable(),
  reason: z.string().trim().min(5, 'Explain why this attendance is being added'),
});

export const updateSettingsSchema = z
  .object({
    institutionName: z.string().trim().min(2).optional(),
    threshold: z.number().int().min(0).max(100).optional(),
    lateCountsPresent: z.boolean().optional(),
    excludeExcused: z.boolean().optional(),
    timezone: z.string().trim().min(1).max(60).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, 'Provide at least one setting to update');

export const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  search: z.string().trim().max(100).optional(),
  classId: z.string().optional(),
  subjectId: z.string().optional(),
  studentId: z.string().optional(),
  status: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  date: z.string().optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  type: z.enum(['class', 'student', 'daily']).optional(),
  mine: z.enum(['true', 'false']).optional(),
});
