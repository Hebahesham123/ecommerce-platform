import "server-only";

import { randomUUID } from "node:crypto";
import type { SesLike } from "@/lib/email-transport";

/**
 * A stand-in for Amazon SES while there is no AWS account: SES_MOCK=1, and
 * never in production (lib/email-transport refuses it there).
 *
 * It answers the calls the app makes the way SES does, and treats the
 * recipients like the SES mailbox simulator:
 *
 *   success@simulator.amazonses.com      delivered
 *   bounce@simulator.amazonses.com       hard bounce
 *   complaint@simulator.amazonses.com    delivered, then a complaint
 *   ooto@simulator.amazonses.com         delivered (out-of-office reply)
 *   suppressionlist@simulator.amazonses.com  bounce (on SES's suppression list)
 *   anything else                        delivered
 *
 * (Labels like success+1@… count as success@….) The events come back a
 * couple of seconds later through the same code the SNS route uses. A new
 * domain verifies on its second Check, as if DNS had caught up.
 */

type Cmd = { constructor: { name: string }; input: Record<string, unknown> };

const g = globalThis as unknown as { __sesMock?: { checks: Map<string, number>; sent24h: number } };

export function sesMock(): SesLike {
  const st = (g.__sesMock ??= { checks: new Map(), sent24h: 0 });
  const tokens = (d: string) => [1, 2, 3].map((n) => `mock${n}${d.replace(/[^a-z0-9]/g, "").slice(0, 20)}`);
  return {
    async send(command: unknown) {
      const c = command as Cmd;
      const i = c.input ?? {};
      switch (c.constructor.name) {
        case "GetAccountCommand":
          return { SendQuota: { MaxSendRate: 14, Max24HourSend: 50000, SentLast24Hours: st.sent24h }, ProductionAccessEnabled: false, SendingEnabled: true };
        case "CreateEmailIdentityCommand":
          st.checks.set(String(i.EmailIdentity), 0);
          return { DkimAttributes: { Tokens: tokens(String(i.EmailIdentity)) } };
        case "GetEmailIdentityCommand": {
          const d = String(i.EmailIdentity);
          const n = (st.checks.get(d) ?? 1) + 1;
          st.checks.set(d, n);
          const ok = n >= 2;
          return { VerifiedForSendingStatus: ok, DkimAttributes: { Status: ok ? "SUCCESS" : "PENDING", Tokens: tokens(d) }, MailFromAttributes: { MailFromDomainStatus: ok ? "SUCCESS" : "PENDING" } };
        }
        case "PutEmailIdentityMailFromAttributesCommand":
        case "CreateTenantResourceAssociationCommand":
          return {};
        case "CreateTenantCommand":
          return { TenantArn: `arn:aws:ses:eu-central-1:000000000000:tenant/${i.TenantName}/mock` };
        case "GetTenantCommand":
          return { Tenant: { TenantArn: `arn:aws:ses:eu-central-1:000000000000:tenant/${i.TenantName}/mock` } };
        case "SendEmailCommand": {
          const to = String((i.Destination as { ToAddresses: string[] }).ToAddresses[0]).toLowerCase();
          const box = to.replace(/\+[^@]*@/, "@");
          const id = `mock-${randomUUID()}`;
          st.sent24h++;
          const mail = { messageId: id, destination: [to] };
          const later = (evt: Record<string, unknown>, ms: number) =>
            setTimeout(() => {
              import("@/lib/email-ses-events").then((m) => m.applySesEvent(evt as never)).catch((e) => console.error("[email] mock event:", (e as Error).message));
            }, ms);
          if (box === "bounce@simulator.amazonses.com" || box === "suppressionlist@simulator.amazonses.com")
            later({ eventType: "Bounce", mail, bounce: { bounceType: "Permanent", bounceSubType: box.startsWith("bounce") ? "General" : "OnAccountSuppressionList", bouncedRecipients: [{ emailAddress: to }] } }, 2000);
          else {
            later({ eventType: "Delivery", mail, delivery: {} }, 1500);
            if (box === "complaint@simulator.amazonses.com") later({ eventType: "Complaint", mail, complaint: { complainedRecipients: [{ emailAddress: to }] } }, 3000);
          }
          return { MessageId: id };
        }
        default:
          throw Object.assign(new Error(`mock: ${c.constructor.name} not supported`), { name: "BadRequestException" });
      }
    },
  };
}
