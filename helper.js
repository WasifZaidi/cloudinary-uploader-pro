export const isFileReadable = (file) => {
    return new Promise((resolve) => {
        if (!file || file.size === 0) return resolve(false);

        const reader = new FileReader();
        reader.onload = () => resolve(true);
        reader.onerror = () => resolve(false);
        reader.readAsArrayBuffer(file.slice(0, 10)); // read small chunk
    });
};

export const trimFileName = (name, maxLength = 15) => {
    if (name.length <= maxLength) return name;
    const ext = name.split(".").pop();
    return name.slice(0, maxLength - ext.length - 3) + "..." + ext;
};

export const validateImageDimensions = (file, minWidth, minHeight) => {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            const isValid = img.width >= minWidth && img.height >= minHeight;
            const aspectRatio = img.width / img.height;
            const isStandardRatio = aspectRatio >= 1.2 && aspectRatio <= 1.8; // Common real estate aspect ratios
            resolve({ isValid, width: img.width, height: img.height, isStandardRatio });
        };
        img.onerror = () => resolve({ isValid: false });
        img.src = URL.createObjectURL(file);
    });
};

export const getVideoDuration = (file) => {
    return new Promise((resolve) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.onloadedmetadata = () => {
            resolve(video.duration);
            URL.revokeObjectURL(video.src);
        };
        video.src = URL.createObjectURL(file);
    });
};

// upload large files in chunks --
export const uploadWithProgress = async ({ url, formData, file, CHUNK_SIZE, signal, onProgress }) => {
    const fileSize = file.size;
    // Small files: use original single-shot upload
    if (fileSize <= CHUNK_SIZE) {
        return uploadChunk({ url, formData, signal, onProgress });
    }

    // Large files: chunked resumable upload
    let uploadedBytes = 0;
    let uniqueUploadId = crypto.randomUUID(); // ties all chunks together

    // Extract non-file fields from formData
    const baseFields = {};
    for (const [key, value] of formData.entries()) {
        if (key !== "file") baseFields[key] = value;
    }

    while (uploadedBytes < fileSize) {
        if (signal?.aborted) throw new DOMException("Aborted", "AbortError");

        const chunkEnd = Math.min(uploadedBytes + CHUNK_SIZE, fileSize);
        const chunk = file.slice(uploadedBytes, chunkEnd);

        const chunkFormData = new FormData();
        Object.entries(baseFields).forEach(([k, v]) => chunkFormData.append(k, v));
        chunkFormData.append("file", chunk);

        const rangeHeader = `bytes ${uploadedBytes}-${chunkEnd - 1}/${fileSize}`;

        const result = await uploadChunk({
            url,
            formData: chunkFormData,
            signal,
            extraHeaders: {
                "X-Unique-Upload-Id": uniqueUploadId,
                "Content-Range": rangeHeader,
            },
            onProgress: (chunkPercent) => {
                const overallBytes = uploadedBytes + (chunkPercent / 100) * (chunkEnd - uploadedBytes);
                onProgress?.(Math.round((overallBytes / fileSize) * 100));
            },
        });

        uploadedBytes = chunkEnd;

        // Only the final chunk returns the full Cloudinary response
        if (uploadedBytes >= fileSize) return result;
    }

};

// upload in single shot
export const uploadChunk = ({ url, formData, signal, extraHeaders = {}, onProgress }) => {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            return reject(new DOMException("Aborted", "AbortError"));
        }


        const xhr = new XMLHttpRequest();

        xhr.open("POST", url);

        // Apply extra headers (for chunked uploads)
        Object.entries(extraHeaders).forEach(([k, v]) => xhr.setRequestHeader(k, v));


        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && onProgress) {
                const percent = Math.round((event.loaded / event.total) * 100);
                onProgress(percent);
            }
        };

        xhr.onload = () => {
            try {
                const data = JSON.parse(xhr.responseText || "{}");

                if (xhr.status >= 200 && xhr.status < 300) {
                    resolve(data);
                } else {
                    const cloudinaryError =
                        data?.error?.message ||
                        data?.error ||
                        `Cloudinary error (${xhr.status})`;

                    reject(new Error(cloudinaryError));
                }
            } catch {
                reject(new Error("Invalid Cloudinary response"));
            }
        };

        xhr.onerror = () => reject(new Error("Network error"));

        if (signal) {
            signal.addEventListener(
                "abort",
                () => {
                    if (xhr.readyState !== XMLHttpRequest.DONE) {
                        xhr.abort();
                    }
                    reject(new DOMException("Aborted", "AbortError"));
                },
                { once: true } // ✅ prevents memory leak
            );
        }


        xhr.send(formData);
    });
};

export const saveFileMetaLocal = ({ cloudFile, previewId, setState }) => {
    const doc = {
        id: previewId,
        cloudinary: {
            url: cloudFile.url,
            publicId: cloudFile.public_id,
            resourceType: cloudFile.resource_type,
            format: cloudFile.format,
            size: cloudFile.bytes,
        },
        meta: {
            originalName: cloudFile.original_filename,
            type: cloudFile.resource_type,
            uploadedAt: new Date().toISOString(),
        },
        status: "success",
        coverPhoto: false,
    };
    setState(prev => {
        const updated = [...prev, doc];
        // auto cover photo logic
        if (updated.length === 1) {
            updated[0].coverPhoto = true;
        }
        return updated;
    })
    return doc;
}