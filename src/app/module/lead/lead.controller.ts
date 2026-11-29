import { Request, Response } from "express";
import httpStatus from "http-status";
import { RequestUser } from "../../middleware/checkAuth";
import { getAuditActor } from "../../utils/auditLogger";
import { catchAsync } from "../../utils/catchAsync";
import { sendResponse } from "../../utils/sendResponse";
import { LeadService } from "./lead.service";

const createLead = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.createLead(
    getAuditActor(req),
    req.user as RequestUser,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: "Lead added successfully",
    data: result,
  });
});

const getLeads = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.getLeads(req.user as RequestUser, req.query);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Leads retrieved successfully",
    data: result.data,
    meta: result.meta,
  });
});

const getLeadBoard = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.getLeadBoard(
    req.user as RequestUser,
    req.query,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead board retrieved successfully",
    data: result,
  });
});

const getLeadSummary = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.getLeadSummary(req.user as RequestUser);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead summary retrieved successfully",
    data: result,
  });
});

const getAssignees = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.getAssignees(req.user as RequestUser);

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Assignees retrieved successfully",
    data: result,
  });
});

const getLeadById = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.getLeadById(
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead retrieved successfully",
    data: result,
  });
});

const updateLead = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.updateLead(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead updated successfully",
    data: result,
  });
});

const updateLeadStatus = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.updateLeadStatus(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead status updated",
    data: result,
  });
});

const assignLead = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.assignLead(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: result.assignedTo
      ? `Lead assigned to ${result.assignedTo.name}`
      : "Lead unassigned",
    data: result,
  });
});

const addLeadActivity = catchAsync(async (req: Request, res: Response) => {
  const result = await LeadService.addLeadActivity(
    req.user as RequestUser,
    req.params.id as string,
    req.body,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.CREATED,
    message: result.type === "CALL" ? "Call logged" : "Note added",
    data: result,
  });
});

const deleteLead = catchAsync(async (req: Request, res: Response) => {
  await LeadService.deleteLead(
    getAuditActor(req),
    req.user as RequestUser,
    req.params.id as string,
  );

  sendResponse(res, {
    success: true,
    statusCode: httpStatus.OK,
    message: "Lead deleted",
    data: null,
  });
});

export const LeadController = {
  createLead,
  getLeads,
  getLeadBoard,
  getLeadSummary,
  getAssignees,
  getLeadById,
  updateLead,
  updateLeadStatus,
  assignLead,
  addLeadActivity,
  deleteLead,
};
