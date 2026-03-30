import { getVideoDuration, isFileReadable, trimFileName, validateImageDimensions, uploadWithProgress, saveFileMetaLocal } from './helper';

// -- important states --
const [media, setMedia] = useState([]); // storing main data
const [mediaPreviews, setMediaPreviews] = useState([]); // storing preview and progress


//   -- important refs --
// -- for storing controller signal of file uploading to allow cancel
const uploadControllers = useRef({});

// -- for tracking profgress these refs helps to donot rerender so fast because progress can update 10 times in a second
const updateTimeoutRef = useRef(null);
const progressRef = useRef({});



// --- MEDIA VALIDATION RULES --
const MAX_FILES = 5;
const MAX_IMAGE_SIZE = 10 * 1024 * 1024;
const MAX_VIDEO_SIZE = 30 * 1024 * 1024;
const MAX_PDF_SIZE = 10 * 1024 * 1024;
const MAX_FILE_SIZE = 30 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ALLOWED_VIDEO_TYPES = ["video/mp4", "video/mov", "video/avi"];
const ALLOWED_PDF_TYPES = ["application/pdf"];
const ALLOWED_TYPES = [
    ...ALLOWED_IMAGE_TYPES,
    ...ALLOWED_VIDEO_TYPES,
    ...ALLOWED_PDF_TYPES
]
const MIN_IMAGE_WIDTH = 100;
const MIN_IMAGE_HEIGHT = 100;
const CHUNK_SIZE = 5 * 1024 * 1024; // 20MB chunks

//  == Functions ==

// first function that runs after user select file---
const handleFileChange = async (e) => {
    const selectedFiles = Array.from(e.target.files);
    if (!selectedFiles.length) return;

    try {
        if (media.length + selectedFiles.length > MAX_FILES) {
            setToast({
                id: crypto.randomUUID(),
                type: "error",
                message: `Maximum ${MAX_FILES} files allowed.`,
            });
            e.target.value = "";
            return;
        }

        const existingNames = new Set(mediaPreviews.map(f => f.name));
        const validFiles = [];
        const previews = [];

        for (const file of selectedFiles) {
            const tempId = crypto.randomUUID();
            const fileName = trimFileName(file.name);

            const isAllowedType = ALLOWED_TYPES.includes(file.type);
            const isImage = ALLOWED_IMAGE_TYPES.includes(file.type);
            const isVideo = ALLOWED_VIDEO_TYPES.includes(file.type);
            const isPDF = ALLOWED_PDF_TYPES.includes(file.type);

            let errorMessage = null;
            let duration = null;

            // ❌ Duplicate check
            if (existingNames.has(file.name)) {
                errorMessage = "Duplicate file not allowed.";
            } else {
                existingNames.add(file.name);
            }

            // ❌ Type validation (STRICT)
            if (!errorMessage && !isAllowedType) {
                errorMessage = `Unsupported file type. Allowed: Images, Videos, PDFs.`;
            }

            // ❌ Readability check
            if (!errorMessage) {
                const readable = await isFileReadable(file);
                if (!readable) errorMessage = "Corrupted or unreadable file.";
            }

            // ❌ Size validation
            if (!errorMessage && isImage && file.size > MAX_IMAGE_SIZE) {
                errorMessage = `Image exceeds ${MAX_IMAGE_SIZE / 1024 / 1024}MB limit.`;
            }

            if (!errorMessage && isVideo && file.size > MAX_VIDEO_SIZE) {
                errorMessage = `Video exceeds ${MAX_VIDEO_SIZE / 1024 / 1024}MB limit.`;
            }

            if (!errorMessage && isPDF && file.size > MAX_PDF_SIZE) {
                errorMessage = `PDF exceeds ${MAX_PDF_SIZE / 1024 / 1024}MB limit.`;
            }

            // ❌ Image dimensions
            if (!errorMessage && isImage) {
                const dimCheck = await validateImageDimensions(file, MIN_IMAGE_WIDTH, MIN_IMAGE_HEIGHT);
                if (!dimCheck.isValid) {
                    errorMessage = `Minimum resolution: ${MIN_IMAGE_WIDTH}×${MIN_IMAGE_HEIGHT}px.`;
                }
            }

            // ❌ Video duration
            if (!errorMessage && isVideo) {
                duration = await getVideoDuration(file);
                if (duration > 300) errorMessage = "Video duration exceeds 5 minutes.";
            }

            // ✅ Preview (always show preview)
            const objectUrl = URL.createObjectURL(file);

            previews.push({
                src: objectUrl,
                name: file.name,
                tempId,
                type: isVideo ? "video" : isPDF ? "pdf" : "image",
                size: file.size,
                status: errorMessage ? "error" : "pending",
                errorMessage,
                duration,
                isExisting: false,
            });

            // ✅ Only valid files go to upload queue
            if (!errorMessage) {
                validFiles.push({ file, tempId });
            } else {
                setToast({
                    id: crypto.randomUUID(),
                    type: "error",
                    message: `❌ ${fileName}: ${errorMessage}`,
                });
            }
        }

        // ✅ Add previews immediately (UX boost)
        setMediaPreviews(prev => [...prev, ...previews]);

        // ❌ No valid files → stop upload
        if (!validFiles.length) return;

        // ============================
        // 🚀 Upload with concurrency
        // ============================

        const CONCURRENCY_LIMIT = 3;

        const uploadQueue = async (tasks, limit) => {
            const results = [];
            const executing = [];

            for (const task of tasks) {
                const p = task().then(res => executing.splice(executing.indexOf(p), 1) && res);
                results.push(p);
                executing.push(p);

                if (executing.length >= limit) await Promise.race(executing);
            }

            return Promise.allSettled(results);
        };

        const uploadTasks = validFiles.map(({ file, tempId }) => async () => {
            try {
                setMediaPreviews(prev =>
                    prev.map(p => (p.tempId === tempId ? { ...p, status: "uploading" } : p))
                );

                const cloudFile = await uploadToCloudinary(file, tempId, (percent) => {
                    progressRef.current[tempId] = percent;

                    console.log()
                    if (!updateTimeoutRef.current) {
                        updateTimeoutRef.current = setTimeout(() => {
                            setMediaPreviews(prev =>
                                prev.map(p =>
                                    p.tempId === tempId ? { ...p, percent } : p
                                )
                            );
                            updateTimeoutRef.current = null;
                        }, 100)
                    }
                });


                if (!cloudFile) return { success: false };

                saveFileMetaLocal({ cloudFile, tempId, setState: setMedia });
                setMediaPreviews(prev =>
                    prev.map(p => (p.tempId === tempId ? { ...p, status: "success", public_id: cloudFile.public_id, url: cloudFile.url } : p))
                );

                return { success: true };
            } catch (err) {
                const isAbort = err.name === "AbortError" || err.message === "Aborted";
                setMediaPreviews(prev =>
                    prev.map(p => (p.tempId === tempId ? { ...p, status: isAbort ? "cancelled" : "failed" } : p))
                );
                if (isAbort) {
                    console.warn("Upload cancelled:", tempId);
                } else {
                    setToast({
                        id: crypto.randomUUID(),
                        type: "error",
                        message: `Upload failed: ${file.name}`,
                    });
                    console.error(err);
                }
                return null;
            }
        });

        await uploadQueue(uploadTasks, CONCURRENCY_LIMIT);
    } catch (err) {
        console.error("handleFileChange error:", err);
    } finally {
        e.target.value = "";
    }
};

//  function getting signature and forwarding to uploadWithProgress
const uploadToCloudinary = async (file, tempId, onProgress) => {
    const controller = new AbortController();
    uploadControllers.current[tempId] = controller;
    try {
        // ✅ Hard limit check (enterprise safety)
        if (file.size > MAX_FILE_SIZE) {
            throw new Error(`File size exceeds ${MAX_FILE_SIZE} Limit`);
        }

        // 1️⃣ Get signature from backend
        const sigRes = await apiFetch(
            `${process.env.NEXT_PUBLIC_API_URL}/cloudinary-signature/chats`,
            { credentials: "include", signal: controller.signal }
        );

        if (!sigRes.ok) throw new Error("Failed to get upload signature");
        const sigData = await sigRes.json();

        // 2️⃣ Resource type detection (CORRECT LOGIC)
        let resourceType = "image";

        if (file.type.startsWith("video/")) {
            resourceType = "video";
        } else if (file.type === "application/pdf") {
            resourceType = "raw";
        }

        const uploadUrl = `https://api.cloudinary.com/v1_1/${sigData.cloudName}/${resourceType}/upload`;

        // 3️⃣ Prepare form data
        const formData = new FormData();
        formData.append("file", file);
        formData.append("api_key", sigData.apiKey);
        formData.append("timestamp", sigData.timestamp);
        formData.append("signature", sigData.signature);
        formData.append("upload_preset", "Chats_horizon");

        // 4️⃣ Upload with progress (Cloudinary handles large files internally)
        const finalData = await uploadWithProgress({
            url: uploadUrl,
            formData,
            file,
            CHUNK_SIZE,
            signal: controller.signal,
            onProgress,
        });

        // ✅ Ensure progress ends at 100%
        onProgress?.(100);

        return {
            url: finalData.secure_url,
            public_id: finalData.public_id,
            resource_type: finalData.resource_type,
            bytes: finalData.bytes,
            format: finalData.format,
            original_filename: file.name,
        };
    } catch (err) {
        if (err.name === "AbortError" || err.message === "Aborted") {
            console.warn("Upload cancelled:", tempId);
        } else {
            console.error("Cloudinary Upload Error:", err.message);
            throw err;
        }
    } finally {
        delete uploadControllers.current[tempId];
    }
};

const deleteFile = async (tempId) => {
    // Immediate UI Feedback (Optimistic)
    // We find the metadata before filtering so we have the info needed for cleanup
    const previewToDelete = mediaPreviews.find(p => p.tempId === tempId);
    const docToDelete = media.find(d => d.id === tempId);
    if (!previewToDelete) return;

    try {
        // Abort ongoing upload if it's still running
        if (uploadControllers.current[tempId]) {
            uploadControllers.current[tempId]?.abort();
            delete uploadControllers.current[tempId];
        }

        //  Memory Cleanup: Revoke Blob URL
        if (previewToDelete.src?.startsWith("blob:")) {
            URL.revokeObjectURL(previewToDelete.src);
        }

        // 4️⃣ State Cleanup: Sync Previews and Documents
        setMediaPreviews(prev => prev.filter(p => p.tempId !== tempId));
        setMedia(prev => prev.filter(d => d.id !== tempId));

        // Cloudinary Cleanup Logic
        // STRATEGY:
        // Only delete files from Cloudinary immediately if they were newly uploaded
        // during the current session.
        //
        // If 'isExisting' is true, defer deletion until the form is submitted.
        // This ensures proper handling for both create and update workflows.

        const publicId = previewToDelete.public_id || docToDelete?.cloudinary?.publicId;
        const resourceType = previewToDelete.resource_type || docToDelete?.cloudinary?.resourceType;

        if (publicId && !previewToDelete.isExisting) {
            // Use navigator.sendBeacon or a standard fetch for "fire and forget" cleanup
            apiFetch(`${process.env.NEXT_PUBLIC_API_URL}/cloudinary/delete`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({
                    publicId,
                    resourceType: resourceType || "image"
                }),
            }).then(async (res) => {
                const data = await res.json();
                if (!res.ok) console.warn("Cloudinary cleanup background task failed:", data.message);
            }).catch(err => console.error("Cloudinary Cleanup Error:", err));
        }

    } catch (err) {
        console.error("Remove file error:", err);
        setToast({
            id: crypto.randomUUID(),
            type: "error",
            message: "Failed to remove file appropriately.",
        });
    }
};

return (
    <>
        {/* //  (Note: here iam just showing how to show previews you can modify style based on your requirements--) */}

        {/* // Main input for selecting files */}
        <label className="cursor-pointer p-2 hover:bg-gray-100 rounded-md transition-colors text-gray-500 hover:text-gray-700">
            <input type="file" multiple hidden onChange={handleFileChange} accept="image/*,video/*,application/pdf" />
            <Paperclip className="w-5 h-5" />
        </label>
        {/* previews */}
        <div className="flex gap-4 overflow-x-auto p-3 pb-8 scrollbar-hide">
            {mediaPreviews.map((file, idx) => {
                const isPDF = file.name?.toLowerCase().endsWith(".pdf") || file.type === "pdf";
                const isVideo = file.type === "video";
                const progress = typeof file.percent === "number" ? file.percent : 0;
                return (
                    <div
                        key={file.tempId || idx}
                        className="relative flex-shrink-0 group animate-in fade-in zoom-in duration-200"
                    >
                        <div
                            className={`relative w-20 h-20 overflow-hidden border-2 bg-gray-50 transition-all shadow-sm group-hover:shadow-md
                  ${file.status === "error" || file.status === "failed"
                                    ? "border-red-500 bg-red-50"
                                    : file.status === "success"
                                        ? "border-green-500"
                                        : "border-gray-100 group-hover:border-blue-300"
                                }`}
                        >
                            {/* Preview Content */}
                            {isPDF ? (
                                <div className="flex flex-col items-center justify-center w-full h-full bg-red-50 text-red-500">
                                    <FileText className="w-6 h-6" />
                                    <span className="text-[10px] font-bold mt-1">PDF</span>
                                </div>
                            ) : isVideo ? (
                                <div className="relative w-full h-full bg-black">
                                    <video src={file.src} className="w-full h-full object-cover opacity-80" />
                                    <div className="absolute inset-0 flex items-center justify-center">
                                        <div className="w-7 h-7 rounded-full bg-white/30 backdrop-blur-sm border border-white/50 flex items-center justify-center">
                                            <Play className="w-3 h-3 text-white" />
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <img
                                    src={file.src}
                                    alt={file.name || "Preview"}
                                    className={`w-full h-full object-cover transition-transform duration-300 
                      ${file.status === "error" ? "" : "group-hover:scale-110"}`}
                                />
                            )}

                            {/* Uploading Overlay */}
                            {file.status === "uploading" && (
                                <div className="absolute inset-0 bg-white/60 backdrop-blur-[1px] flex flex-col items-center justify-center">
                                    <div className="w-6 h-6 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mb-1"></div>
                                    <span className="text-[10px] font-semibold text-blue-600">
                                        {progress}%
                                    </span>
                                </div>
                            )}

                            {/* Progress Bar */}
                            {file.status === "uploading" && (
                                <div className="absolute bottom-0 left-0 w-full h-1 bg-gray-200">
                                    <div
                                        className="h-full bg-blue-500 transition-all duration-200"
                                        style={{ width: `${progress}%` }}
                                    />
                                </div>
                            )}

                            {/* Error Overlay */}
                            {(file.status === "error" || file.status === "failed") && (
                                <div className="absolute inset-0 bg-red-500/15 backdrop-blur-[1px] flex flex-col items-center justify-center text-red-600">
                                    <AlertCircle className="w-6 h-6 mb-1" />
                                    <span className="text-[9px] font-semibold text-center px-1">
                                        Failed
                                    </span>
                                </div>
                            )}

                            {/* Success Checkmark */}
                            {file.status === "success" && (
                                <div className="absolute top-1 right-1 w-5 h-5 bg-green-500 border-2 border-white rounded-full flex items-center justify-center shadow-sm">
                                    <CheckCircle className="w-3 h-3 text-white" />
                                </div>
                            )}
                        </div>

                        {/* Remove Button */}
                        <button
                            type="button"
                            onClick={() => deleteFile(file.tempId)}
                            className="absolute -top-2 -right-2 w-6 h-6 bg-white text-gray-400 hover:text-red-500 rounded-full shadow-lg border border-gray-200 flex items-center justify-center transition-all opacity-0 group-hover:opacity-100 hover:scale-110 active:scale-95 z-20"
                        >
                            <X className="w-3.5 h-3.5" />
                        </button>

                        {/* File Name */}
                        <div className="absolute -bottom-6 left-0 right-0 flex justify-center pointer-events-none">
                            <span className="text-[10px] font-medium text-gray-500 truncate max-w-[75px]">
                                {file.name || "Untitled"}
                            </span>
                        </div>
                    </div>
                );
            })}
        </div>
    </>
)