import mongoose from "mongoose";
import { randomUUID } from "node:crypto";

const { Schema } = mongoose;

const OPERATION_STATUSES = [
  "PENDING",
  "IN_PROGRESS",
  "RETRY_REQUIRED",
  "COMPLETED",
];

const TASK_STATUSES = ["PENDING", "IN_PROGRESS", "COMPLETED", "FAILED"];

const isUuidV4 = (value) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );

// Sanitized failure information only.
// Never persist credentials, raw stack traces or secrets.
const TaskErrorSchema = new Schema(
  {
    stage: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    code: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    message: {
      type: String,
      trim: true,
      maxlength: 500,
    },
  },
  { _id: false },
);

const DeletionTaskSchema = new Schema(
  {
    status: {
      type: String,
      enum: TASK_STATUSES,
      required: true,
      default: "PENDING",
    },

    attemptCount: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: "Task attemptCount must be an integer.",
      },
    },

    lastAttemptAt: {
      type: Date,
      default: null,
    },

    completedAt: {
      type: Date,
      default: null,
    },

    lastError: {
      type: TaskErrorSchema,
      default: null,
    },
  },
  { _id: false },
);

DeletionTaskSchema.pre("validate", function () {
  if (this.status === "COMPLETED" && !this.completedAt) {
    this.invalidate(
      "completedAt",
      "A completed task must have a completion timestamp.",
    );
  }

  if (this.status !== "COMPLETED" && this.completedAt !== null) {
    this.invalidate(
      "completedAt",
      "An incomplete task cannot have a completion timestamp.",
    );
  }
});

const WorkerLeaseSchema = new Schema(
  {
    ownerId: {
      type: String,
      default: null,
    },

    leaseToken: {
      type: String,
      default: null,
      validate: {
        validator: (value) => value === null || isUuidV4(value),
        message: "Worker lease token must be a UUID v4.",
      },
    },

    expiresAt: {
      type: Date,
      default: null,
    },

    heartbeatAt: {
      type: Date,
      default: null,
    },

    claimVersion: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: "Worker claimVersion must be an integer.",
      },
    },
  },
  { _id: false },
);

const MaterialDeletionOperationSchema = new Schema(
  {
    operationId: {
      type: String,
      required: true,
      unique: true,
      default: randomUUID,
      validate: {
        validator: isUuidV4,
        message: "operationId must be a UUID v4.",
      },
    },

    materialId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: "LearningMaterial",
    },

    userId: {
      type: Schema.Types.ObjectId,
      required: true,
      immutable: true,
      ref: "User",
    },

    storageReference: {
      type: String,
      required: true,
      immutable: true,
      trim: true,
      validate: {
        validator: (value) =>
          typeof value === "string" && value.trim().length > 0,
        message: "storageReference cannot be empty.",
      },
    },

    status: {
      type: String,
      enum: OPERATION_STATUSES,
      required: true,
      default: "PENDING",
    },

    tasks: {
      documentChunks: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },

      messages: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },

      conversations: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },

      s3Object: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },

      qdrantPoints: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },

      learningMaterial: {
        type: DeletionTaskSchema,
        required: true,
        default: () => ({}),
      },
    },

    workerLease: {
      type: WorkerLeaseSchema,
      required: true,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  },
);

// Enforce one retained operation per material and owner.
MaterialDeletionOperationSchema.index(
  { materialId: 1, userId: 1 },
  { unique: true },
);

// Support recovery discovery by operation status.
MaterialDeletionOperationSchema.index({ status: 1 });

const MaterialDeletionOperation = mongoose.model(
  "MaterialDeletionOperation",
  MaterialDeletionOperationSchema,
);

export default MaterialDeletionOperation;
