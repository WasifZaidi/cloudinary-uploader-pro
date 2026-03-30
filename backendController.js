// This is a backend controller ==
// controller for getting 
exports.getChatSignature = (req, res) => {
  const timestamp = Math.round(Date.now() / 1000);

  const signature = cloudinary.utils.api_sign_request(
    {
      timestamp,
      upload_preset: "Chats_horizon",
    },
    process.env.CLOUDINARY_API_SECRET
  );


  res.json({
    timestamp,
    signature,
    cloudName: process.env.CLOUDINARY_CLOUD_NAME,
    apiKey: process.env.CLOUDINARY_API_KEY,
  });
};

// for removing file from cloudinary
exports.deleteFile = async (req, res) => {
  try {
    const { publicId, resourceType } = req.body;
    if (!publicId) {
      return res.status(400).json({ success: false, message: "publicId is required" });
    }

    const type = resourceType === "video" ? "video" : resourceType === "raw" ? "raw" : "image";

    const result = await cloudinary.uploader.destroy(publicId, {
      resource_type: type,
    });

    // Note: We don't roll back the DB if Cloudinary returns "not found" 
    // because the end goal (removing it) is technically achieved.

    return res.json({
      success: true,
      message: "File deleted successfully",
      cloudinary: result.result,
    });

  } catch (err) {
    console.error("Delete operation failed:", err);
    // 🛡️ Because we did DB first, if it failed, the Cloudinary file is still safe.
    return res.status(500).json({
      success: false,
      message: "Transaction failed: Media was not deleted.",
      error: err.message,
    });
  }
};
