import { Request, Response } from "express";
import httpStatus from "http-status";
import { IQuery } from "../../interfaces";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { getRequestMeta } from "../auth/auth.utils";
import { BlogService } from "./blog.service";

const getCoverFile = (req: Request) => {
  const files = req.files as { coverImage?: Express.Multer.File[] } | undefined;

  return files?.coverImage?.[0] ?? null;
};

const createBlogPost = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.createBlogPost(
    req.body,
    getCoverFile(req),
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Blog post created successfully",
    data: result,
  });
});

const getAllBlogPostsByAdmin = catchAsync(
  async (req: Request, res: Response) => {
    const result = await BlogService.getAllBlogPostsByAdmin(
      req.query as IQuery,
    );

    sendResponse(res, {
      success: true,
      statusCode: httpStatus.OK,
      message: "Blog posts retrieved successfully",
      data: result.data,
      meta: result.meta,
    });
  },
);

const getBlogPostById = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.getBlogPostById(req.params.id as string);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog post retrieved successfully",
    data: result,
  });
});

const updateBlogPost = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.updateBlogPost(
    req.params.id as string,
    req.body,
    getCoverFile(req),
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog post updated successfully",
    data: result,
  });
});

const deleteBlogPost = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.deleteBlogPost(
    req.params.id as string,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog post deleted successfully",
    data: result,
  });
});

const getAllBlogPosts = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.getAllBlogPosts(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog posts retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getBlogPostBySlug = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.getBlogPostBySlug(
    req.params.slug as string,
    req.user,
    getRequestMeta(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog post retrieved successfully",
    data: result,
  });
});

const getAllBlogCategories = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.getAllBlogCategories(req.query as IQuery);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog categories retrieved successfully",
    data: result,
  });
});

const createBlogCategory = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.createBlogCategory(
    req.body,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Blog category created successfully",
    data: result,
  });
});

const updateBlogCategory = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.updateBlogCategory(
    req.params.id as string,
    req.body,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog category updated successfully",
    data: result,
  });
});

const deleteBlogCategory = catchAsync(async (req: Request, res: Response) => {
  const result = await BlogService.deleteBlogCategory(
    req.params.id as string,
    getAuditActor(req),
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Blog category deleted successfully",
    data: result,
  });
});

export const BlogController = {
  createBlogPost,
  getAllBlogPostsByAdmin,
  getBlogPostById,
  updateBlogPost,
  deleteBlogPost,
  getAllBlogPosts,
  getBlogPostBySlug,
  getAllBlogCategories,
  createBlogCategory,
  updateBlogCategory,
  deleteBlogCategory,
};
