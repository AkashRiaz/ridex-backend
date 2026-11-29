export interface IRejectReferralPayload {
  reason: string;
}

// event payload (appEvents)
export interface IReferralRewardedEvent {
  referralId: string;
  referrerId: string;
  refereeName: string;
  couponCode: string;
  amount: number;
  expiresAt: Date;
}
