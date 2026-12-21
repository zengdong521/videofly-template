import { VideoStatus, db, videos, generationCharges } from "@/db";
import { chargeGeneration, reverseCharge, screenMedia } from "./creem-generation";
import { and, desc, eq, lt } from "drizzle-orm";
import { nanoid } from "nanoid";
import { getStorage } from "@/lib/storage";
import { getModelConfig, calculateModelCredits } from "../config/credits";
import { getProvider, type ProviderType, type VideoTaskResponse } from "../ai";
import {
  isModelModeSupported,
  isModelSupported,
  normalizeGenerationMode,
} from "../ai/model-mapping";
import { creditService } from "./credit";
import { generateSignedCallbackUrl } from "@/ai/utils/callback-signature";
import { emitVideoEvent } from "@/lib/video-events";
import { ApiError } from "@/lib/api/error";
import { getConfiguredAIProvider } from "@/ai/provider-config";

export interface GenerateVideoParams {
  userId: string;
  prompt: string;
  model: string; // "sora-2"
  duration?: number;
  aspectRatio?: string; // "16:9" | "9:16"
  quality?: string; // "standard" | "high"
  imageUrl?: string; // image-to-video
  imageUrls?: string[]; // image-to-video (multi-image)
  videoUrls?: string[]; // reference-to-video
  audioUrls?: string[]; // reference-to-video
  mode?: string;
  outputNumber?: number;
  generateAudio?: boolean;
}

export interface VideoGenerationResult {
  videoUuid: string;
  taskId: string;
  provider: ProviderType;
  status: string;
  estimatedTime?: number;
  creditsUsed: number;
}

export class VideoService {
  private callbackBaseUrl: string;

  constructor() {
    this.callbackBaseUrl = process.env.AI_CALLBACK_URL || "";
  }

  /**
   * Create video generation task
   */
  async generate(params: GenerateVideoParams): Promise<VideoGenerationResult> {
    const modelConfig = getModelConfig(params.model);
    if (!modelConfig || modelConfig.enabled === false) {
      throw new ApiError(`Unsupported model: ${params.model}`, 400, {
        code: "UNSUPPORTED_MODEL",
        model: params.model,
      });
    }

    const effectiveDuration = params.duration || modelConfig.durations[0] || 5;

    const hasImageInput =
      (params.imageUrls && params.imageUrls.length > 0) || Boolean(params.imageUrl);
    const hasVideoInput = Boolean(params.videoUrls && params.videoUrls.length > 0);
    const hasAudioInput = Boolean(params.audioUrls && params.audioUrls.length > 0);
    const hasInputMedia = hasImageInput || hasVideoInput || hasAudioInput;
    const resolvedMode = normalizeGenerationMode(params.mode, hasImageInput);
    const outputNumber = Math.max(1, params.outputNumber ?? 1);
    const creditsRequired = calculateModelCredits(params.model, {
      duration: effectiveDuration,
      quality: params.quality,
      mode: resolvedMode,
      hasVideoInput,
    }) * outputNumber;

    if (
      (resolvedMode === "image-to-video" ||
        resolvedMode === "reference-to-video" ||
        resolvedMode === "frames-to-video") &&
      !hasInputMedia
    ) {
      throw new ApiError(
        `Mode ${resolvedMode} requires uploaded input media`,
        400,
        {
          code: "MISSING_INPUT_MEDIA",
          mode: resolvedMode,
          model: params.model,
        }
      );
    }

    if (
      (resolvedMode === "reference-to-video" || resolvedMode === "frames-to-video") &&
      hasAudioInput &&
      !hasImageInput &&
      !hasVideoInput
    ) {
      throw new ApiError(
        "Reference audio requires at least one image or video input",
        400,
        {
          code: "INVALID_REFERENCE_AUDIO_INPUT",
          mode: resolvedMode,
          model: params.model,
        }
      );
    }

    if (hasInputMedia && !modelConfig.supportImageToVideo) {
      throw new ApiError(
        `Model ${params.model} does not support media-guided video generation`,
        400,
        {
          code: "IMAGE_TO_VIDEO_NOT_SUPPORTED",
          model: params.model,
        }
      );
    }

    const configuredProvider = getConfiguredAIProvider();
    if (configuredProvider && !isModelSupported(params.model, configuredProvider)) {
      throw new ApiError(
        `Model ${params.model} is not available for provider ${configuredProvider}`,
        400,
        {
          code: "MODEL_NOT_AVAILABLE_FOR_PROVIDER",
          model: params.model,
          provider: configuredProvider,
        }
      );
    }

    const actualProvider = configuredProvider || modelConfig.provider;
    if (!isModelModeSupported(params.model, actualProvider, resolvedMode)) {
      throw new ApiError(
        `Mode ${resolvedMode} is not supported for model ${params.model} on provider ${actualProvider}`,
        400,
        {
          code: "MODE_NOT_SUPPORTED",
          model: params.model,
          mode: resolvedMode,
          provider: actualProvider,
        }
      );
    }

    const videoUuid = `vid_${nanoid(21)}`;
    await screenMedia(params.userId, [...new Set([
      ...(params.imageUrl ? [params.imageUrl] : []), ...(params.imageUrls ?? []),
      ...(params.videoUrls ?? []), ...(params.audioUrls ?? []),
    ])]);

    const [videoResult] = await db
      .insert(videos)
      .values({
        uuid: videoUuid,
        userId: params.userId,
        prompt: params.prompt,
        model: params.model,
        parameters: {
          duration: params.duration,
          aspectRatio: params.aspectRatio,
          quality: params.quality,
          outputNumber,
          mode: resolvedMode,
          imageUrl: params.imageUrl,
          imageUrls: params.imageUrls,
          videoUrls: params.videoUrls,
          audioUrls: params.audioUrls,
          generateAudio: params.generateAudio,
        },
        status: VideoStatus.PENDING,
        startImageUrl: params.imageUrls?.[0] || params.imageUrl || null,
        creditsUsed: creditsRequired,
        duration: effectiveDuration,
        aspectRatio: params.aspectRatio || null,
        provider: actualProvider,
        updatedAt: new Date(),
      })
      .returning({ uuid: videos.uuid, id: videos.id });

    if (!videoResult) {
      throw new Error("Failed to create video record");
    }

    try {
      await chargeGeneration(params.userId, videoUuid, params.prompt, creditsRequired);
    } catch (error) {
      await db
        .update(videos)
        .set({
          status: VideoStatus.FAILED,
          creditsUsed: 0,
          errorMessage: error instanceof ApiError ? error.message : "Unable to authorize generation",
          updatedAt: new Date(),
        })
        .where(eq(videos.uuid, videoResult.uuid));

      throw error;
    }

    try {
      const provider = getProvider(actualProvider);
      const callbackUrl = this.callbackBaseUrl
        ? generateSignedCallbackUrl(`${this.callbackBaseUrl}/${actualProvider}`, videoUuid)
        : undefined;
      const result = await provider.createTask({
        model: params.model,
        prompt: params.prompt,
        duration: effectiveDuration,  // ✅ 使用计算后的时长
        aspectRatio: params.aspectRatio,
        quality: params.quality,
        imageUrl: params.imageUrl,
        imageUrls: params.imageUrls,
        videoUrls: params.videoUrls,
        audioUrls: params.audioUrls,
        mode: resolvedMode,
        outputNumber,
        generateAudio: params.generateAudio,
        callbackUrl,
      });

      await db
        .update(videos)
        .set({
          status: VideoStatus.GENERATING,
          externalTaskId: result.taskId,
          provider: actualProvider,
          updatedAt: new Date(),
        })
        .where(and(eq(videos.uuid, videoUuid), eq(videos.status, VideoStatus.PENDING)));

      return {
        videoUuid: videoResult.uuid,
        taskId: result.taskId,
        provider: actualProvider,
        status: "GENERATING",
        estimatedTime: result.estimatedTime,
        creditsUsed: creditsRequired,
      };
    } catch (error) {
      await this.tryFailGeneration(videoUuid, "Could not start generation");
      throw error;
    }
  }

  /**
   * Handle AI Callback
   */
  async handleCallback(
    providerType: ProviderType,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    payload: any,
    videoUuid: string
  ): Promise<void> {
    const provider = getProvider(providerType);
    const result = provider.parseCallback(payload);

    const [video] = await db
      .select()
      .from(videos)
      .where(eq(videos.uuid, videoUuid))
      .limit(1);

    if (!video) {
      console.error(`Video not found: ${videoUuid}`);
      return;
    }

    if (video.status === VideoStatus.PENDING && !video.externalTaskId) {
      throw new Error("Provider task not yet linked; retry callback");
    }
    if (video.provider !== providerType || !video.externalTaskId || video.externalTaskId !== result.taskId) {
      console.error(
        `Task ID mismatch: expected ${video.externalTaskId}, got ${result.taskId}`
      );
      return;
    }

    if (result.status === "completed" && result.videoUrl) {
      await this.tryCompleteGeneration(video.uuid, result);
    } else if (result.status === "failed" || result.status === "completed") {
      await this.tryFailGeneration(video.uuid, result.error?.message);
    }
  }

  /**
   * Get task status (for frontend polling)
   */
  async refreshStatus(
    videoUuid: string,
    userId: string
  ): Promise<{
    status: string;
    videoUrl?: string;
    error?: string;
  }> {
    const [video] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.uuid, videoUuid), eq(videos.userId, userId)))
      .limit(1);

    if (!video) {
      throw new Error("Video not found");
    }

    if (video.status === VideoStatus.COMPLETED || video.status === VideoStatus.FAILED) {
      return {
        status: video.status,
        videoUrl: video.videoUrl || undefined,
        error: video.errorMessage || undefined,
      };
    }

    if (video.externalTaskId && video.provider) {
      try {
        const provider = getProvider(video.provider as ProviderType);
        const result = await provider.getTaskStatus(video.externalTaskId);

        if (result.status === "completed" && result.videoUrl) {
          const updated = await this.tryCompleteGeneration(video.uuid, result);
          return {
            status: updated.status,
            videoUrl: updated.videoUrl || undefined,
          };
        }

        if (result.status === "failed" || result.status === "completed") {
          const updated = await this.tryFailGeneration(
            video.uuid,
            result.error?.message
          );
          return {
            status: updated.status,
            error: updated.errorMessage || undefined,
          };
        }
        if (result.status === "processing" && video.status === VideoStatus.PENDING) {
          await db
            .update(videos)
            .set({
              status: VideoStatus.GENERATING,
              updatedAt: new Date(),
            })
            .where(and(eq(videos.uuid, video.uuid), eq(videos.status, VideoStatus.PENDING)));
          return { status: VideoStatus.GENERATING };
        }
      } catch (error) {
        console.error("Failed to refresh status from provider:", error);
      }
    }

    return { status: video.status };
  }

  /**
   * Refresh status by external task id
   */
  async refreshStatusByTaskId(taskId: string, userId: string) {
    const [video] = await db
      .select()
      .from(videos)
      .where(and(eq(videos.externalTaskId, taskId), eq(videos.userId, userId)))
      .limit(1);

    if (!video) {
      throw new Error("Video not found");
    }

    return this.refreshStatus(video.uuid, userId);
  }

  /**
   * Try to complete generation (transaction + optimistic lock)
   */
  async tryCompleteGeneration(
    videoUuid: string,
    result: VideoTaskResponse
  ): Promise<{ status: string; videoUrl?: string | null }> {
    const deliveryFailure = new Error("Could not save generated video");
    return db.transaction(async (trx) => {
      const [video] = await trx
        .select()
        .from(videos)
        .where(eq(videos.uuid, videoUuid))
        .for("update");

      if (!video) {
        throw new Error("Video not found");
      }

      if (video.status === VideoStatus.COMPLETED) {
        return { status: video.status, videoUrl: video.videoUrl };
      }
      if (video.status === VideoStatus.FAILED) {
        return { status: video.status, videoUrl: null };
      }

      if (
        video.status !== VideoStatus.GENERATING &&
        video.status !== VideoStatus.UPLOADING
      ) {
        return { status: video.status, videoUrl: video.videoUrl };
      }

      await trx
        .update(videos)
        .set({
          status: VideoStatus.UPLOADING,
          originalVideoUrl: result.videoUrl,
          updatedAt: new Date(),
        })
        .where(eq(videos.uuid, videoUuid));

      const key = `videos/${videoUuid}/${Date.now()}.mp4`;
      let uploaded;
      try {
        uploaded = await getStorage().downloadAndUpload({
          sourceUrl: result.videoUrl!,
          key,
          contentType: "video/mp4",
        });
      } catch {
        throw deliveryFailure;
      }

      const [charge] = await trx.select().from(generationCharges).where(eq(generationCharges.videoUuid, videoUuid));
      if (!charge) await creditService.settle(videoUuid); // pre-migration hold
      else if (charge.state !== "debited") throw new Error("Generation not paid");
      else await trx.update(generationCharges).set({ state: "settled", updatedAt: new Date() })
        .where(eq(generationCharges.videoUuid, videoUuid));

      await trx
        .update(videos)
        .set({
          status: VideoStatus.COMPLETED,
          videoUrl: uploaded.url,
          thumbnailUrl: result.thumbnailUrl || null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(videos.uuid, videoUuid));

      emitVideoEvent({
        userId: video.userId,
        videoUuid,
        status: "COMPLETED",
        videoUrl: uploaded.url,
        thumbnailUrl: result.thumbnailUrl || null,
      });

      return { status: VideoStatus.COMPLETED, videoUrl: uploaded.url };
    }).catch(async error => {
      if (error !== deliveryFailure) throw error;
      // Wait for the upload transaction to release the video lock before reversing.
      return this.tryFailGeneration(videoUuid, deliveryFailure.message);
    });
  }

  /**
   * Try to mark as failed (transaction + optimistic lock)
   */
  private async tryFailGeneration(
    videoUuid: string,
    errorMessage?: string
  ): Promise<{ status: string; errorMessage?: string | null }> {
    const failed = await db.transaction(async (trx) => {
      const [video] = await trx
        .select()
        .from(videos)
        .where(eq(videos.uuid, videoUuid))
        .for("update");

      if (!video) {
        throw new Error("Video not found");
      }

      if (video.status === VideoStatus.COMPLETED || video.status === VideoStatus.FAILED) {
        return { status: video.status, errorMessage: video.errorMessage };
      }

      const [charge] = await trx.select().from(generationCharges).where(eq(generationCharges.videoUuid, videoUuid));
      if (!charge) await creditService.release(videoUuid);
      else if (charge.state === "debited") {
        await trx.update(generationCharges).set({ state: "refund_pending", updatedAt: new Date() })
          .where(eq(generationCharges.videoUuid, videoUuid));
      }

      await trx
        .update(videos)
        .set({
          status: VideoStatus.FAILED,
          errorMessage: errorMessage || "Generation failed",
          updatedAt: new Date(),
        })
        .where(eq(videos.uuid, videoUuid));

      emitVideoEvent({
        userId: video.userId,
        videoUuid,
        status: "FAILED",
        error: errorMessage || "Generation failed",
      });

      return {
        status: VideoStatus.FAILED,
        errorMessage: errorMessage || "Generation failed",
      };
    });
    if (failed.status === VideoStatus.FAILED) {
      const [charge] = await db.select().from(generationCharges).where(eq(generationCharges.videoUuid, videoUuid));
      if (charge?.state === "refund_pending" && charge.debitId) {
        await reverseCharge({ ...charge, debitId: charge.debitId });
      }
    }
    return failed;
  }

  /**
   * Get video details
   */
  async getVideo(uuid: string, userId: string) {
    const [video] = await db
      .select()
      .from(videos)
      .where(
        and(
          eq(videos.uuid, uuid),
          eq(videos.userId, userId),
          eq(videos.isDeleted, false)
        )
      )
      .limit(1);
    return video ?? null;
  }

  /**
   * Get user video list
   */
  async listVideos(
    userId: string,
    options?: {
      limit?: number;
      cursor?: string;
      status?: string;
    }
  ) {
    const limit = options?.limit || 20;

    const conditions = [
      eq(videos.userId, userId),
      eq(videos.isDeleted, false),
    ];

    if (options?.status) {
      conditions.push(eq(videos.status, options.status as typeof VideoStatus[keyof typeof VideoStatus]));
    }

    if (options?.cursor) {
      const [cursorVideo] = await db
        .select({ createdAt: videos.createdAt })
        .from(videos)
        .where(eq(videos.uuid, options.cursor))
        .limit(1);

      if (cursorVideo) {
        conditions.push(lt(videos.createdAt, cursorVideo.createdAt));
      }
    }

    const list = await db
      .select()
      .from(videos)
      .where(and(...conditions))
      .orderBy(desc(videos.createdAt))
      .limit(limit + 1);

    const hasMore = list.length > limit;
    if (hasMore) list.pop();

    return {
      videos: list,
      nextCursor: hasMore ? list[list.length - 1]?.uuid : undefined,
    };
  }

  /**
   * Delete video (soft delete)
   */
  async deleteVideo(uuid: string, userId: string): Promise<void> {
    await db
      .update(videos)
      .set({ isDeleted: true, updatedAt: new Date() })
      .where(and(eq(videos.uuid, uuid), eq(videos.userId, userId)));
  }
}

export const videoService = new VideoService();
