import mongoose from "mongoose";

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);

    const hello = await mongoose.connection.db.admin().command({
      hello: 1,
    });

    console.log("MongoDB topology:", {
      type: hello.setName
        ? "Replica Set"
        : hello.msg === "isdbgrid"
          ? "Sharded Cluster"
          : "Standalone",
      transactionCapable: Boolean(hello.setName || hello.msg === "isdbgrid"),
    });
    console.log("MongoDB connected successfully");
  } catch (error) {
    console.error("MongoDB connection failed: ", error.message);
    process.exit(1);
  }
};

export default connectDB;
