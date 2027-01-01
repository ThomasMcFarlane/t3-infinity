export type HostApprovalDecision =
  | "accept"
  | "acceptForSession"
  | "acceptAlways"
  | "decline"
  | "cancel";

export type SerialisedApprovalUserInputOption = {
  readonly decision: HostApprovalDecision;
  readonly label: string;
};

export type SerialisedApprovalUserInputItem = {
  readonly requestId: string;
  readonly chatKey: string;
  readonly environmentId: string | null;
  readonly threadId: string | null;
  readonly threadTitle: string | null;
  readonly projectKey?: string;
  readonly projectName?: string;
  readonly projectIconUrl?: string;
  readonly expiresAt?: string | number;
  readonly status?: string;
  readonly source: "child" | "thread";
  readonly requestKind: "permission";
  readonly title: string;
  readonly detail: string;
  readonly command: null;
  readonly allowSession: boolean;
  readonly reason: string | null;
  readonly appName: string | null;
  readonly responseCapability: string;
  readonly canRespond: boolean;
  readonly isResponding: boolean;
  readonly fullAccessOverride: boolean;
  readonly supportsFeedback: boolean;
  readonly options: ReadonlyArray<SerialisedApprovalUserInputOption>;
};

export type SerialisedApprovalUserInput = {
  readonly item: SerialisedApprovalUserInputItem;
  readonly questionId: string;
  readonly decisionToAnswerValue: Readonly<Record<string, string>>;
};

export function isApprovalUserInput(userInput: unknown): boolean;

export function serialiseApprovalUserInput(
  userInput: unknown,
  options?: {
    chatKey?: string | null;
    environmentId?: string | null;
    threadId?: string | null;
    threadTitle?: string | null;
    projectKey?: string | null;
    projectName?: string | null;
    projectIconUrl?: string | null;
    source?: string;
    canOperate?: boolean;
    isResponding?: boolean;
  },
): SerialisedApprovalUserInput | null;

export function filterVisibleUserInputs<T>(
  userInputs: ReadonlyArray<T>,
  pillHandlesApprovals: boolean,
): ReadonlyArray<T>;
