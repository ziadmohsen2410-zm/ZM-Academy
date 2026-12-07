package com.example.zm_control_room

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.nio.ByteBuffer

/**
 * Renders one still image into a short silent MP4 on the device.
 *
 * The picture gets a slow zoom and a fade in/out, frames are converted to YUV
 * and handed to the platform H.264 encoder, and MediaMuxer writes the file.
 * No third-party library, so nothing here carries a GPL obligation.
 */
object ClipEncoderPlugin {
    private const val CHANNEL = "zm_ai/clip"
    private const val MIME = MediaFormat.MIMETYPE_VIDEO_AVC

    fun register(messenger: BinaryMessenger) {
        MethodChannel(messenger, CHANNEL).setMethodCallHandler { call, result ->
            if (call.method != "renderClip") {
                result.notImplemented()
                return@setMethodCallHandler
            }
            val bytes = call.argument<ByteArray>("image")
            val outputPath = call.argument<String>("outputPath")
            val width = call.argument<Int>("width") ?: 720
            val height = call.argument<Int>("height") ?: 1280
            val durationMs = call.argument<Int>("durationMs") ?: 3500
            val fps = call.argument<Int>("fps") ?: 30
            if (bytes == null || outputPath == null) {
                result.error("BAD_ARGS", "image and outputPath are required", null)
                return@setMethodCallHandler
            }
            Thread {
                try {
                    render(bytes, outputPath, width, height, durationMs, fps)
                    result.success(outputPath)
                } catch (error: Throwable) {
                    result.error("ENCODE_FAILED", error.message ?: "encode failed", null)
                }
            }.start()
        }
    }

    private fun pickColorFormat(codec: MediaCodec): Int {
        val supported = codec.codecInfo.getCapabilitiesForType(MIME).colorFormats.toList()
        val preferred = listOf(
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar,
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar,
            MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible
        )
        for (candidate in preferred) {
            if (supported.contains(candidate)) return candidate
        }
        return MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible
    }

    private fun render(
        imageBytes: ByteArray,
        outputPath: String,
        width: Int,
        height: Int,
        durationMs: Int,
        fps: Int
    ) {
        val source = BitmapFactory.decodeByteArray(imageBytes, 0, imageBytes.size)
            ?: throw IllegalStateException("The image could not be decoded.")
        val frameCount = maxOf(1, durationMs * fps / 1000)
        val codec = MediaCodec.createEncoderByType(MIME)
        val colorFormat = pickColorFormat(codec)
        val format = MediaFormat.createVideoFormat(MIME, width, height)
        format.setInteger(MediaFormat.KEY_COLOR_FORMAT, colorFormat)
        format.setInteger(MediaFormat.KEY_BIT_RATE, 4_000_000)
        format.setInteger(MediaFormat.KEY_FRAME_RATE, fps)
        format.setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        codec.start()

        val target = File(outputPath)
        target.parentFile?.mkdirs()
        if (target.exists()) target.delete()
        val muxer = MediaMuxer(outputPath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
        var trackIndex = -1
        var muxerStarted = false
        val bufferInfo = MediaCodec.BufferInfo()
        val frameBitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(frameBitmap)
        val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
        val fadePaint = Paint()
        val yuv = ByteArray(width * height * 3 / 2)
        var frame = 0
        var inputDone = false
        var sawEnd = false

        try {
            while (!sawEnd) {
                if (!inputDone) {
                    val inputIndex = codec.dequeueInputBuffer(10_000)
                    if (inputIndex >= 0) {
                        val presentationTime = frame * 1_000_000L / fps
                        if (frame >= frameCount) {
                            codec.queueInputBuffer(
                                inputIndex, 0, 0, presentationTime,
                                MediaCodec.BUFFER_FLAG_END_OF_STREAM
                            )
                            inputDone = true
                        } else {
                            drawFrame(canvas, frameBitmap, source, frame, frameCount, width, height, paint, fadePaint)
                            toYuv(frameBitmap, yuv, width, height, colorFormat)
                            val buffer = codec.getInputBuffer(inputIndex)
                            if (buffer != null) {
                                buffer.clear()
                                buffer.put(yuv)
                                codec.queueInputBuffer(inputIndex, 0, yuv.size, presentationTime, 0)
                            } else {
                                codec.queueInputBuffer(inputIndex, 0, 0, presentationTime, 0)
                            }
                            frame++
                        }
                    }
                }
                val outputIndex = codec.dequeueOutputBuffer(bufferInfo, 10_000)
                if (outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    trackIndex = muxer.addTrack(codec.outputFormat)
                    muxer.start()
                    muxerStarted = true
                } else if (outputIndex >= 0) {
                    val buffer = codec.getOutputBuffer(outputIndex)
                    val isConfig = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) != 0
                    if (buffer != null && bufferInfo.size > 0 && muxerStarted && !isConfig) {
                        buffer.position(bufferInfo.offset)
                        buffer.limit(bufferInfo.offset + bufferInfo.size)
                        muxer.writeSampleData(trackIndex, buffer, bufferInfo)
                    }
                    codec.releaseOutputBuffer(outputIndex, false)
                    if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) sawEnd = true
                }
            }
        } finally {
            try {
                codec.stop()
            } catch (_: Throwable) {
            }
            codec.release()
            if (muxerStarted) {
                try {
                    muxer.stop()
                } catch (_: Throwable) {
                }
            }
            muxer.release()
            frameBitmap.recycle()
            if (source !== frameBitmap) source.recycle()
        }
        if (!target.exists() || target.length() == 0L) {
            throw IllegalStateException("The clip file was not written.")
        }
    }

    /** Draws one frame: a slow zoom from 1.0 to 1.12 plus a fade in and out. */
    private fun drawFrame(
        canvas: Canvas,
        frameBitmap: Bitmap,
        source: Bitmap,
        frame: Int,
        frameCount: Int,
        width: Int,
        height: Int,
        paint: Paint,
        fadePaint: Paint
    ) {
        val progress = if (frameCount <= 1) 0f else frame.toFloat() / (frameCount - 1).toFloat()
        val zoom = 1f + 0.12f * progress
        canvas.drawColor(Color.BLACK)

        // Cover the frame with the image, keeping its aspect ratio, then zoom.
        val scale = maxOf(width.toFloat() / source.width, height.toFloat() / source.height) * zoom
        val drawWidth = source.width * scale
        val drawHeight = source.height * scale
        val left = ((width - drawWidth) / 2f).toInt()
        val top = ((height - drawHeight) / 2f).toInt()
        paint.alpha = 255
        canvas.drawBitmap(
            source,
            Rect(0, 0, source.width, source.height),
            Rect(left, top, left + drawWidth.toInt(), top + drawHeight.toInt()),
            paint
        )

        // Fade from black for the first 12% and back to black for the last 12%.
        val fade = when {
            progress < 0.12f -> 1f - (progress / 0.12f)
            progress > 0.88f -> (progress - 0.88f) / 0.12f
            else -> 0f
        }
        if (fade > 0f) {
            fadePaint.color = Color.BLACK
            fadePaint.alpha = (fade * 255f).toInt().coerceIn(0, 255)
            canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), fadePaint)
        }
    }

    /** Converts the frame to the YUV layout the chosen encoder colour format expects. */
    private fun toYuv(bitmap: Bitmap, out: ByteArray, width: Int, height: Int, colorFormat: Int) {
        val argb = IntArray(width * height)
        bitmap.getPixels(argb, 0, width, 0, 0, width, height)
        val frameSize = width * height
        val semiPlanar = colorFormat != MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar

        for (index in 0 until frameSize) {
            val color = argb[index]
            val red = (color shr 16) and 0xFF
            val green = (color shr 8) and 0xFF
            val blue = color and 0xFF
            val y = ((66 * red + 129 * green + 25 * blue + 128) shr 8) + 16
            out[index] = y.coerceIn(0, 255).toByte()
        }

        var chromaIndex = frameSize
        var vIndex = if (semiPlanar) -1 else frameSize + frameSize / 4
        var row = 0
        while (row < height) {
            var column = 0
            while (column < width) {
                var uSum = 0
                var vSum = 0
                var count = 0
                for (dy in 0 until 2) {
                    for (dx in 0 until 2) {
                        val x = column + dx
                        val y = row + dy
                        if (x >= width || y >= height) continue
                        val color = argb[y * width + x]
                        val red = (color shr 16) and 0xFF
                        val green = (color shr 8) and 0xFF
                        val blue = color and 0xFF
                        uSum += ((-38 * red - 74 * green + 112 * blue + 128) shr 8) + 128
                        vSum += ((112 * red - 94 * green - 18 * blue + 128) shr 8) + 128
                        count++
                    }
                }
                if (count > 0) {
                    val u = (uSum / count).coerceIn(0, 255).toByte()
                    val v = (vSum / count).coerceIn(0, 255).toByte()
                    if (semiPlanar) {
                        out[chromaIndex] = u
                        out[chromaIndex + 1] = v
                        chromaIndex += 2
                    } else {
                        out[chromaIndex] = u
                        out[vIndex] = v
                        chromaIndex++
                        vIndex++
                    }
                }
                column += 2
            }
            row += 2
        }
    }
}
