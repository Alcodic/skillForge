import mongoose from "mongoose";

const MessageSourceSchema = new mongoose.Schema(
  {
    chunkId: {
      type: String,
      required: true,
      trim: true,
    },

    sequence: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Source sequence must be an integer.",
      },
    },

    startOffset: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Source start offset must be an integer.",
      },
    },

    endOffset: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: "Source end offset must be an integer.",
      },
    },

    source: {
      pageStart: {
        type: Number,
        min: 1,
        validate: {
          validator: Number.isInteger,
          message: "Page start must be an integer.",
        },
      },

      pageEnd: {
        type: Number,
        min: 1,
        validate: {
          validator: Number.isInteger,
          message: "Page end must be an integer.",
        },
      },
    },
  },
  {
    _id: false,
  },
);

MessageSourceSchema.pre("validate", function () {
  if (
    Number.isInteger(this.startOffset) &&
    Number.isInteger(this.endOffset) &&
    this.endOffset < this.startOffset
  ) {
    this.invalidate(
      "endOffset",
      "Source end offset must be greater than or equal to start offset.",
    );
  }

  if (
    this.source?.pageStart !== undefined &&
    this.source?.pageEnd !== undefined &&
    this.source.pageEnd < this.source.pageStart
  ) {
    this.invalidate(
      "source.pageEnd",
      "Page end must be greater than or equal to page start.",
    );
  }
});

const MessageSchema = new mongoose.Schema(
  {
    conversationId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "Conversation",
    },

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },

    role: {
      type: String,
      enum: ["user", "assistant"],
      required: true,
    },

    content: {
      type: String,
      required: true,
      validate: {
        validator: (value) =>
          typeof value === "string" && value.trim().length > 0,
        message: "Message content cannot be empty.",
      },
    },

    sources: {
      type: [MessageSourceSchema],
      default: [],
    },

    status: {
      type: String,
      enum: ["PENDING", "COMPLETED", "FAILED"],
      required: true,
    },

    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 128,
    },

    replyToMessageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Message",
    },

    errorCode: {
      type: String,
      trim: true,
      maxlength: 64,
      match: /^[A-Z0-9_]+$/,
    },
  },
  {
    timestamps: true,
  },
);

// Support chronological conversation history.
MessageSchema.index({
  conversationId: 1,
  createdAt: 1,
});

// Support ownership-scoped message queries.
MessageSchema.index({
  userId: 1,
  conversationId: 1,
  createdAt: 1,
});

MessageSchema.index(
  {
    userId: 1,
    conversationId: 1,
    idempotencyKey: 1,
  },
  {
    unique: true,
    partialFilterExpression: {
      role: "user",
      idempotencyKey: { $type: "string" },
    },
  },
);

MessageSchema.index(
  {
    replyToMessageId: 1,
  },
  {
    unique: true,
    partialFilterExpression: {
      replyToMessageId: { $type: "objectId" },
    },
  },
);

const Message = mongoose.model("Message", MessageSchema);

export default Message;
