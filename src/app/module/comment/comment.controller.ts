import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { getRequestMeta } from "../auth/auth.utils";
import { CommentService } from "./comment.service";

const getComments = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.getComments(req.user, req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Comments retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const getReplies = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.getReplies(
    req.user,
    req.params.id as string,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Replies retrieved",
    data: result.data,
    meta: result.meta,
  });
});

const createComment = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.createComment(
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: result.parentId ? "Reply posted" : "Comment posted",
    data: result,
  });
});

const updateComment = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.updateComment(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Comment updated",
    data: result,
  });
});

const deleteComment = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.deleteComment(
    req.user as RequestUser,
    req.params.id as string,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Comment deleted",
    data: result,
  });
});

const likeComment = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.likeComment(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Comment liked",
    data: result,
  });
});

const unlikeComment = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.unlikeComment(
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

const removeCommentByAdmin = catchAsync(async (req: Request, res: Response) => {
  const result = await CommentService.removeCommentByAdmin(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Comment removed",
    data: result,
  });
});

const restoreCommentByAdmin = catchAsync(
  async (req: Request, res: Response) => {
    const result = await CommentService.restoreCommentByAdmin(
      req.user as RequestUser,
      req.params.id as string,
      getRequestMeta(req),
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Comment restored",
      data: result,
    });
  },
);

export const CommentController = {
  getComments,
  getReplies,
  createComment,
  updateComment,
  deleteComment,
  likeComment,
  unlikeComment,
  removeCommentByAdmin,
  restoreCommentByAdmin,
};
