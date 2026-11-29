import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { InvoiceService } from "./invoice.service";

const createInvoice = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.createInvoice(
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Invoice created. Choose how to pay.",
    data: result,
  });
});

const quoteInvoice = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.quoteInvoice(
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Price calculated",
    data: result,
  });
});

const getMyInvoices = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.getMyInvoices(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Invoices retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getAllInvoices = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.getAllInvoices(req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Invoices retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getInvoiceById = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.getInvoiceById(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Invoice retrieved successfully",
    data: result,
  });
});

const cancelMyInvoice = catchAsync(async (req: Request, res: Response) => {
  const result = await InvoiceService.cancelMyInvoice(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Invoice cancelled",
    data: result,
  });
});

export const InvoiceController = {
  createInvoice,
  quoteInvoice,
  getMyInvoices,
  getAllInvoices,
  getInvoiceById,
  cancelMyInvoice,
};
