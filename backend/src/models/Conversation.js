import mongoose from "mongoose";

const ConversationSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "User",
    },

    materialId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
      ref: "LearningMaterial",
    },

    title: {
      type: String,
      required: true,
      trim: true,
      default: "New conversation",
    },

    status: {
      type: String,
      enum: ["ACTIVE"],
      required: true,
      default: "ACTIVE",
    },

    lastMessageAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  },
);

// Support user- and material-scoped conversation listing.
ConversationSchema.index({
  userId: 1,
  materialId: 1,
  updatedAt: -1,
});

const Conversation = mongoose.model("Conversation", ConversationSchema);

export default Conversation;
