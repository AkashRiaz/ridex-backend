import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { getRequestMeta } from "../auth/auth.utils";
import { IPostFiles } from "./post.interface";
import { PostService } from "./post.service";

const getPostFiles = (req: Request): IPostFiles => ({
  images:
    (req.files as Record<string, Express.Multer.File[]> | undefined)?.images ??
    [],
});

const createPost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.createPost(
    req.user as RequestUser,
    req.body,
    getPostFiles(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Post published",
    data: result,
  });
});

const getVideoUploadSignature = catchAsync(
  async (req: Request, res: Response) => {
    const result = PostService.getVideoUploadSignature(req.user as RequestUser);

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Upload signature created",
      data: result,
    });
  },
);

const getAllPosts = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getAllPosts(req.user, req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Posts retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const getMyPosts = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getMyPosts(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Your posts retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const getSavedPosts = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getSavedPosts(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Saved posts retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const getAllPostsByAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getAllPostsByAdmin(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Posts retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const getPostById = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getPostById(
    req.user,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post retrieved",
    data: result,
  });
});

const updatePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.updatePost(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
    getPostFiles(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post updated",
    data: result,
  });
});

const deletePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.deletePost(
    req.user as RequestUser,
    req.params.id as string,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post deleted",
    data: result,
  });
});

const likePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.likePost(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post liked",
    data: result,
  });
});

const unlikePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.unlikePost(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Like removed",
    data: result,
  });
});

const savePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.savePost(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post saved",
    data: result,
  });
});

const unsavePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.unsavePost(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post removed from saved",
    data: result,
  });
});

const sharePost = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.sharePost(
    req.user,
    req.params.id as string,
    getRequestMeta(req).ipAddress ?? "unknown",
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Share recorded",
    data: result,
  });
});

const getPostLikes = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.getPostLikes(
    req.user,
    req.params.id as string,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Likes retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const removePostByAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.removePostByAdmin(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post removed",
    data: result,
  });
});

const restorePostByAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await PostService.restorePostByAdmin(
    req.user as RequestUser,
    req.params.id as string,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Post restored",
    data: result,
  });
});

export const PostController = {
  createPost,
  getVideoUploadSignature,
  getAllPosts,
  getMyPosts,
  getSavedPosts,
  getAllPostsByAdmin,
  getPostById,
  updatePost,
  deletePost,
  likePost,
  unlikePost,
  savePost,
  unsavePost,
  sharePost,
  getPostLikes,
  removePostByAdmin,
  restorePostByAdmin,
};
