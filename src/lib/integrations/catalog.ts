// The Integrations catalogue: every tool a business can connect to Mindbird,
// what it does for them, how they connect it, and what it sends us — or, for
// Slack and the CRMs, what Mindbird tells it.
//
// Pure data, imported by the portal and the server alike, so the screen a
// business sees and the checks the server applies come from one list. A tool
// is "available" only when its connector exists; "next" ones are shown so a
// business knows they are coming, with the honest reason they are not here yet.

export type IntegrationCategory = "ecommerce" | "payments" | "scheduling" | "leads" | "crm" | "automation" | "team";

export const CATEGORY_LABELS: Record<IntegrationCategory, string> = {
  ecommerce: "Online store & shipping",
  payments: "Payments",
  scheduling: "Appointments & bookings",
  leads: "Lead sources & forms",
  crm: "CRM",
  automation: "Automation tools",
  team: "Team alerts",
};

export interface IntegrationField {
  key: string;
  label: string;
  /** Stored encrypted and never shown again. */
  secret?: boolean;
  required?: boolean;
  placeholder?: string;
  hint?: string;
}

/** A value an automation can put into a template, e.g. {{payload.order_name}}. */
export interface EventField { token: string; label: string; sample: string }

export interface CatalogEvent {
  /** What automations listen for: "<id>.<what happened>". */
  key: string;
  label: string;
  /** What a business typically sends when it happens. */
  suggestion: string;
  fields: EventField[];
}

/**
 * What happens in Mindbird that a tool can be TOLD about — the other direction
 * from CatalogEvent. Slack posts it; a CRM files the person and a note.
 */
export type OutboundEventKey = "lead.created" | "chat.escalated" | "contact.opted_out" | "lead.stage_changed";

export const OUTBOUND_EVENTS: { key: OutboundEventKey; label: string; hint: string }[] = [
  { key: "lead.created", label: "A new lead arrives", hint: "Their first message on any channel, or a Facebook / Instagram lead form" },
  { key: "chat.escalated", label: "A chat needs a person", hint: "The assistant hands the conversation to your team" },
  { key: "contact.opted_out", label: "Someone opts out", hint: "They reply STOP, or are opted out in Mindbird" },
  { key: "lead.stage_changed", label: "A lead moves to a new stage", hint: "In the pipeline, or in LeadSquared. Only leads that came from a Meta ad are sent to Meta." },
];

export interface CatalogEntry {
  id: string;
  name: string;
  category: IntegrationCategory;
  /** Brand colour for the monogram tile — shown when there is no logo, or it fails to load. */
  color: string;
  /** The company's own mark, self-hosted under public/integrations (sources: integration-logos.test.ts). */
  logo?: string;
  blurb: string;
  /** What a business gets from connecting it, in its own words. */
  gives: string[];
  availability: "available" | "builtin" | "next";
  /** For "next": why it is not here yet. */
  pending?: string;
  docsUrl?: string;
  fields?: IntegrationField[];
  /**
   * A secret Mindbird makes for the business to paste into the tool (a webhook
   * signing secret the tool lets them choose). Shown with the webhook URL.
   */
  generated?: { key: string; label: string };
  /** False when the tool needs no URL from us (Calendly: Mindbird subscribes itself). */
  showsWebhookUrl?: boolean;
  /** Where in the tool the URL and secret go, step by step. */
  steps?: string[];
  events?: CatalogEvent[];
  /**
   * Set on tools Mindbird SENDS to (Slack, CRMs): the events it can tell them
   * about. They have no webhook URL and no messages to set up — the business
   * ticks which of these go out (config.events).
   */
  sends?: OutboundEventKey[];
  /** A tool that also works with no event ticked (Google Sheets can be used only to message rows). */
  sendsOptional?: boolean;
  /**
   * Connected by sharing with Mindbird's Google service account rather than
   * pasting a key: the panel shows the address to share with.
   */
  shareWithGoogle?: "sheet" | "calendar";
}

const COUNTRY_FIELD: IntegrationField = {
  key: "defaultCountryCode", label: "Default country code", placeholder: "91",
  hint: "Used when the tool sends a phone number without one. 91 for India.",
};
const TAGS_FIELD = (example: string): IntegrationField => ({
  key: "tags", label: "Tag these contacts as", placeholder: example, hint: "Comma-separated. Leave blank for the default.",
});

const NAME: EventField = { token: "contact.name", label: "Customer name", sample: "Asha Verma" };
const p = (key: string, label: string, sample: string): EventField => ({ token: `payload.${key}`, label, sample });

const ORDER_FIELDS = [NAME, p("order_name", "Order number", "#1042"), p("total", "Order total", "₹2,499"), p("items", "Items", "Blue Kurta and 1 more"), p("status_url", "Order status link", "https://shop.example/orders/…")];

export const CATALOG: CatalogEntry[] = [
  // ── Online store & shipping ───────────────────────────────────────────────
  {
    id: "shopify", name: "Shopify", category: "ecommerce", color: "#5E8E3E", logo: "/integrations/shopify.svg", availability: "available",
    blurb: "Order confirmations, shipping updates and abandoned-cart recovery on WhatsApp.",
    gives: [
      "Order confirmed — with the order number, total and status link",
      "Shipped, out for delivery, delivered — with the tracking link",
      "Abandoned checkout: a reminder with the recovery link, cancelled automatically if they order",
      "Cash-on-delivery orders flagged, so you can ask the buyer to confirm before shipping",
    ],
    docsUrl: "https://help.shopify.com/en/manual/fulfillment/setup/notifications/webhooks",
    fields: [
      { key: "signingKey", label: "Webhook signing key", secret: true, hint: "Add it after your first webhook exists: Shopify shows it under the webhooks list (\"Your webhooks will be signed with …\"). Until it is saved, Shopify's deliveries are refused." },
      { key: "shopDomain", label: "Store domain (optional)", placeholder: "yourstore.myshopify.com", hint: "If set, deliveries from any other store are refused." },
      TAGS_FIELD("Shopify customer"), COUNTRY_FIELD,
    ],
    steps: [
      "In Shopify admin, open Settings → Notifications → Webhooks.",
      "Click Create webhook. Event: Order creation. Format: JSON. URL: the webhook URL above. Save.",
      "Repeat for each event you want: Order payment, Order fulfillment, Order cancellation, Fulfillment update (tracking), Checkout creation (abandoned carts).",
      "Copy the signing key shown under your webhooks list, then Edit settings here and paste it.",
    ],
    events: [
      { key: "shopify.order_created", label: "Order placed", suggestion: "Order confirmation with the order number and total", fields: ORDER_FIELDS },
      { key: "shopify.order_paid", label: "Order paid", suggestion: "Payment received", fields: ORDER_FIELDS },
      { key: "shopify.order_fulfilled", label: "Order shipped", suggestion: "Shipped, with the tracking link", fields: [...ORDER_FIELDS, p("tracking_url", "Tracking link", "https://track.example/…"), p("courier", "Courier", "Delhivery")] },
      { key: "shopify.shipment_update", label: "Shipping status changed", suggestion: "Out for delivery / delivered", fields: [NAME, p("shipment_status", "Status", "out for delivery"), p("tracking_url", "Tracking link", "https://track.example/…")] },
      { key: "shopify.order_cancelled", label: "Order cancelled", suggestion: "Cancellation notice", fields: [...ORDER_FIELDS, p("cancel_reason", "Reason", "customer")] },
      { key: "shopify.checkout_started", label: "Checkout started (abandoned cart)", suggestion: "Send 1 hour later: \"You left something behind\" with the recovery link", fields: [NAME, p("recovery_url", "Recovery link", "https://shop.example/checkouts/…"), p("total", "Cart total", "₹2,499"), p("items", "Items", "Blue Kurta")] },
    ],
  },
  {
    id: "woocommerce", name: "WooCommerce", category: "ecommerce", color: "#7F54B3", logo: "/integrations/woocommerce.png", availability: "available",
    blurb: "Order confirmations and every order-status change from your WordPress store.",
    gives: ["Order received / processing / completed messages", "Failed and cancelled order follow-ups", "Payment link for unpaid orders"],
    docsUrl: "https://woocommerce.com/document/webhooks/",
    generated: { key: "webhookSecret", label: "Secret" },
    fields: [TAGS_FIELD("WooCommerce customer"), COUNTRY_FIELD],
    steps: [
      "In WordPress, open WooCommerce → Settings → Advanced → Webhooks → Add webhook.",
      "Status: Active. Topic: Order created. Delivery URL: the webhook URL above. Secret: the secret above. Save.",
      "Add a second webhook the same way with Topic: Order updated, for status changes.",
    ],
    events: [
      { key: "woocommerce.order_created", label: "Order placed", suggestion: "Order confirmation", fields: [NAME, p("order_number", "Order number", "1042"), p("total", "Total", "₹2,499"), p("items", "Items", "Blue Kurta"), p("payment_url", "Payment link (unpaid orders)", "https://shop.example/checkout/…")] },
      { key: "woocommerce.order_processing", label: "Order processing", suggestion: "We're packing your order", fields: [NAME, p("order_number", "Order number", "1042")] },
      { key: "woocommerce.order_completed", label: "Order completed", suggestion: "Delivered — thank you, plus a review request", fields: [NAME, p("order_number", "Order number", "1042")] },
      { key: "woocommerce.order_cancelled", label: "Order cancelled", suggestion: "Cancellation notice", fields: [NAME, p("order_number", "Order number", "1042")] },
      { key: "woocommerce.order_failed", label: "Payment failed", suggestion: "Help them finish the payment", fields: [NAME, p("order_number", "Order number", "1042"), p("payment_url", "Payment link", "https://shop.example/checkout/…")] },
    ],
  },
  {
    id: "shiprocket", name: "Shiprocket", category: "ecommerce", color: "#7350FF", logo: "/integrations/shiprocket.png", availability: "next",
    blurb: "Shipping updates — picked up, out for delivery, delivered, RTO — for every courier.",
    gives: ["Out-for-delivery and delivered messages", "Failed-delivery and RTO alerts so the buyer can reschedule"],
    pending: "Shiprocket's updates don't include the buyer's phone, so Mindbird must look each order up with a Shiprocket API user. Coming in the next wave.",
  },

  // ── Payments ──────────────────────────────────────────────────────────────
  {
    id: "razorpay", name: "Razorpay", category: "payments", color: "#0C2451", logo: "/integrations/razorpay.svg", availability: "available",
    blurb: "Payment receipts, failed-payment nudges, payment-link and subscription updates on WhatsApp.",
    gives: [
      "A receipt on WhatsApp the moment a payment is captured",
      "A nudge with help when a payment fails",
      "Payment-link paid confirmations (fees, invoices, bookings)",
      "Subscription renewals and halted-subscription alerts",
    ],
    docsUrl: "https://razorpay.com/docs/webhooks/setup-edit-payments/",
    generated: { key: "webhookSecret", label: "Secret" },
    fields: [
      { key: "keyId", label: "API key id (optional)", placeholder: "rzp_live_…", hint: "Only needed to send payment links from Mindbird later. Razorpay → Account & Settings → API Keys." },
      { key: "keySecret", label: "API key secret (optional)", secret: true },
      TAGS_FIELD("Razorpay customer"), COUNTRY_FIELD,
    ],
    steps: [
      "In Razorpay Dashboard, open Account & Settings → Webhooks → Add New Webhook.",
      "Webhook URL: the URL above. Secret: the secret above.",
      "Tick the events: payment.captured, payment.failed, payment_link.paid, refund.processed, subscription.charged, subscription.halted. Create.",
      "Do it once in Test mode to try it, and once in Live mode.",
    ],
    events: [
      { key: "razorpay.payment_captured", label: "Payment received", suggestion: "Receipt with the amount and payment id", fields: [NAME, p("amount", "Amount", "₹19,080"), p("payment_id", "Payment id", "pay_Abc123"), p("description", "Description", "Course fee")] },
      { key: "razorpay.payment_failed", label: "Payment failed", suggestion: "\"Your payment didn't go through — here's how to retry\"", fields: [NAME, p("amount", "Amount", "₹19,080"), p("error", "Reason", "Payment declined by bank")] },
      { key: "razorpay.payment_link_paid", label: "Payment link paid", suggestion: "Thank-you and receipt", fields: [NAME, p("amount", "Amount paid", "₹19,080"), p("reference_id", "Your reference", "INST-1042"), p("description", "Description", "Installment 2")] },
      { key: "razorpay.refund_processed", label: "Refund processed", suggestion: "Refund confirmation", fields: [NAME, p("amount", "Refund amount", "₹499"), p("refund_id", "Refund id", "rfnd_Abc123")] },
      { key: "razorpay.subscription_charged", label: "Subscription renewed", suggestion: "Renewal receipt", fields: [NAME, p("amount", "Amount", "₹999")] },
      { key: "razorpay.subscription_halted", label: "Subscription halted", suggestion: "\"Your subscription is paused — update your payment method\"", fields: [NAME, p("amount", "Amount due", "₹999")] },
    ],
  },
  {
    id: "cashfree", name: "Cashfree", category: "payments", color: "#5C2D91", logo: "/integrations/cashfree.png", availability: "next",
    blurb: "Payment success and failure messages for Cashfree payments and payment links.",
    gives: ["Payment receipts", "Failed and dropped payment nudges"],
    pending: "Cashfree's signature format needs a live sandbox test before we trust it. Next wave.",
  },

  // ── Appointments & bookings ───────────────────────────────────────────────
  {
    id: "calendly", name: "Calendly", category: "scheduling", color: "#006BFF", logo: "/integrations/calendly.svg", availability: "available",
    blurb: "Booking confirmations, reschedules and cancellations on WhatsApp, with the meeting link.",
    gives: ["Booking confirmed — with the date, time and join link", "Rescheduled and cancelled notices", "A pending confirmation is cancelled if they cancel first"],
    docsUrl: "https://developer.calendly.com/api-docs",
    showsWebhookUrl: false,
    fields: [
      { key: "apiToken", label: "Personal access token", secret: true, required: true, hint: "In Calendly, open your profile menu → Developer (or calendly.com/integrations → API & Webhooks) → Personal access tokens. Webhooks need a paid Calendly plan." },
      TAGS_FIELD("Calendly booking"), COUNTRY_FIELD,
    ],
    steps: [
      "In Calendly, create a personal access token: profile menu → Developer → Personal access tokens.",
      "Paste it here and connect — Mindbird sets up the webhook in Calendly for you.",
      "For phone numbers, turn on \"text reminders\" or add a phone question on your event types.",
    ],
    events: [
      { key: "calendly.booking_created", label: "Booking made", suggestion: "Confirmation with the time and join link", fields: [NAME, p("meeting", "Meeting", "Free consultation"), p("when", "Date & time", "Fri, 30 Oct, 4:30 pm"), p("join_url", "Join link", "https://zoom.us/j/…")] },
      { key: "calendly.booking_rescheduled", label: "Booking rescheduled", suggestion: "New time confirmation", fields: [NAME, p("meeting", "Meeting", "Free consultation"), p("when", "New date & time", "Sat, 31 Oct, 11:00 am")] },
      { key: "calendly.booking_canceled", label: "Booking cancelled", suggestion: "\"Sorry we missed you — rebook here\"", fields: [NAME, p("meeting", "Meeting", "Free consultation"), p("cancel_reason", "Reason", "Something came up")] },
    ],
  },
  {
    id: "calcom", name: "Cal.com", category: "scheduling", color: "#111111", logo: "/integrations/calcom.png", availability: "available",
    blurb: "Booking confirmations, reschedules and cancellations from Cal.com on WhatsApp.",
    gives: ["Booking confirmed — with the date, time and meeting link", "Rescheduled and cancelled notices"],
    docsUrl: "https://cal.com/docs/developing/guides/automation/webhooks",
    generated: { key: "webhookSecret", label: "Secret" },
    fields: [TAGS_FIELD("Cal.com booking"), COUNTRY_FIELD],
    steps: [
      "In Cal.com, open Settings → Developer → Webhooks → New.",
      "Subscriber URL: the URL above. Secret: the secret above.",
      "Event triggers: Booking created, Booking rescheduled, Booking cancelled. Save.",
      "Add a phone-number question to your booking form so Mindbird can reach the attendee.",
    ],
    events: [
      { key: "calcom.booking_created", label: "Booking made", suggestion: "Confirmation with the time and meeting link", fields: [NAME, p("meeting", "Meeting", "Demo call"), p("when", "Date & time", "Fri, 30 Oct, 4:30 pm"), p("meeting_url", "Meeting link", "https://cal.com/video/…")] },
      { key: "calcom.booking_rescheduled", label: "Booking rescheduled", suggestion: "New time confirmation", fields: [NAME, p("meeting", "Meeting", "Demo call"), p("when", "New date & time", "Sat, 31 Oct, 11:00 am")] },
      { key: "calcom.booking_cancelled", label: "Booking cancelled", suggestion: "Rebooking link", fields: [NAME, p("meeting", "Meeting", "Demo call"), p("cancel_reason", "Reason", "Something came up")] },
    ],
  },
  {
    id: "google_calendar", name: "Google Calendar", category: "scheduling", color: "#1A73E8", logo: "/integrations/google_calendar.svg", availability: "available",
    blurb: "Customers book a time on your Google Calendar from inside a WhatsApp chat.",
    gives: [
      "A \"Book a slot\" step for your flows: free days, then free times, read live from your calendar",
      "The booking lands on your calendar with the customer's name and WhatsApp number",
      "Only your working hours and days are offered, with the notice you choose",
    ],
    docsUrl: "https://support.google.com/calendar/answer/37082",
    showsWebhookUrl: false,
    shareWithGoogle: "calendar",
    fields: [
      { key: "calendarId", label: "Calendar ID", required: true, placeholder: "you@yourbusiness.com", hint: "Google Calendar → Settings → click your calendar → Integrate calendar → Calendar ID. Your main calendar's ID is your Gmail address." },
      { key: "slotMinutes", label: "Appointment length (minutes)", placeholder: "30" },
      { key: "workStart", label: "Day starts", placeholder: "10:00" },
      { key: "workEnd", label: "Day ends", placeholder: "19:00" },
      { key: "workDays", label: "Working days", placeholder: "Mon-Sat", hint: "Like Mon-Sat, or Mon, Wed, Fri." },
      { key: "noticeHours", label: "Minimum notice (hours)", placeholder: "2", hint: "How soon a customer can book: 2 means nothing within the next two hours." },
      { key: "daysAhead", label: "Days ahead to offer", placeholder: "7" },
      { key: "eventTitle", label: "Event title", placeholder: "Call with {{name}}", hint: "{{name}} is the customer's name." },
    ],
  },

  // ── Lead sources & forms ──────────────────────────────────────────────────
  {
    id: "indiamart", name: "IndiaMART", category: "leads", color: "#2E3192", logo: "/integrations/indiamart.png", availability: "available",
    blurb: "Every IndiaMART buyer enquiry greeted on WhatsApp within seconds, with the product they asked about.",
    gives: ["Instant WhatsApp reply to every enquiry — before competitors call", "Enquiries land in Contacts, tagged with the product", "Works with paid IndiaMART seller plans (Lead Manager)"],
    docsUrl: "https://help.indiamart.com/knowledge-base/integration-of-indiamarts-lead-manager-crm-push-api-with-third-party-crms-real-time-push-of-leads/",
    fields: [TAGS_FIELD("IndiaMART lead"), COUNTRY_FIELD],
    steps: [
      "In IndiaMART Seller panel, open Lead Manager → Import/Export → Push API.",
      "Choose \"Other\", paste the webhook URL above, and confirm with the OTP IndiaMART sends.",
    ],
    events: [
      { key: "indiamart.lead_received", label: "New enquiry", suggestion: "Thank them and share the product brochure or price", fields: [NAME, p("product", "Product asked about", "Industrial Mixer 50L"), p("city", "City", "Pune"), p("message", "Their message", "Need price for 2 units")] },
    ],
  },
  {
    id: "typeform", name: "Typeform", category: "leads", color: "#262627", logo: "/integrations/typeform.png", availability: "available",
    blurb: "Greet everyone who fills your Typeform on WhatsApp, using their answers.",
    gives: ["Instant WhatsApp follow-up to every submission", "Answers available in the message: {{payload.your_field_ref}}"],
    docsUrl: "https://www.typeform.com/developers/webhooks/",
    generated: { key: "webhookSecret", label: "Secret" },
    fields: [TAGS_FIELD("Typeform lead"), COUNTRY_FIELD],
    steps: [
      "In your form, open Connect → Webhooks → Add a webhook. Paste the URL above.",
      "Edit the webhook and paste the secret above into Secret. Turn it on.",
      "Use a Phone number question so Mindbird gets a WhatsApp-ready number.",
    ],
    events: [
      { key: "typeform.form_submitted", label: "Form submitted", suggestion: "Thank them and share the next step", fields: [NAME, p("form", "Form name", "Product enquiry"), p("interest", "An answer (by its field ref)", "Premium plan")] },
    ],
  },
  {
    id: "meta_lead_ads", name: "Facebook & Instagram Lead Ads", category: "leads", color: "#0866FF", logo: "/integrations/meta_lead_ads.svg", availability: "next",
    blurb: "Message every Lead Ad lead on WhatsApp the second they submit the form.",
    gives: ["Instant first message to ad leads", "Lead Ad answers in Contacts"],
    pending: "Each business's Page must grant Mindbird lead access, which needs Meta app review for that permission.",
  },
  {
    id: "justdial", name: "JustDial", category: "leads", color: "#FF6F00", logo: "/integrations/justdial.png", availability: "next",
    blurb: "JustDial enquiries greeted on WhatsApp.",
    gives: ["Instant reply to JustDial leads"],
    pending: "JustDial has no public lead API; it is set up through your JustDial account manager. Use the Webhooks integration with them meanwhile.",
  },
  {
    id: "google_sheets", name: "Google Sheets", category: "leads", color: "#0F9D58", logo: "/integrations/google_sheets.svg", availability: "available",
    blurb: "Message people from rows in a sheet, and log your leads into one.",
    gives: [
      "A row added to a tab → a WhatsApp message, with the row's columns in the template",
      "Each row's status written back into the sheet: sent, skipped or failed, and why",
      "New leads, hand-offs and opt-outs appended to a tab as they happen",
    ],
    docsUrl: "https://support.google.com/docs/answer/9331169",
    showsWebhookUrl: false,
    shareWithGoogle: "sheet",
    sends: ["lead.created", "chat.escalated", "contact.opted_out"],
    sendsOptional: true,
    fields: [
      { key: "spreadsheetUrl", label: "Sheet link", required: true, placeholder: "https://docs.google.com/spreadsheets/d/…", hint: "Open the sheet and copy the address from your browser." },
      { key: "sendTab", label: "Message new rows from this tab", placeholder: "e.g. Send", hint: "Optional. Its first row needs a Phone column. Rows already there when you connect are marked and left alone." },
      { key: "leadsTab", label: "Log events to this tab", placeholder: "Mindbird leads", hint: "Created if it doesn't exist. Only used when you tick an event below." },
      TAGS_FIELD("Google Sheets"), COUNTRY_FIELD,
    ],
    events: [
      { key: "google_sheets.row_added", label: "New row in the sheet", suggestion: "A fee reminder, a welcome, an event invite: whatever the tab is for", fields: [NAME, p("your_column", "Any column, by its header (Fee Amount → fee_amount)", "₹12,000"), p("row", "Row number", "42")] },
    ],
  },

  // ── CRM ───────────────────────────────────────────────────────────────────
  {
    id: "leadsquared", name: "LeadSquared", category: "crm", color: "#1F6FEB", logo: "/integrations/leadsquared.png", availability: "builtin",
    blurb: "Every WhatsApp conversation on the lead's LeadSquared timeline.",
    gives: ["Each WhatsApp message appears on the lead's activity timeline", "New WhatsApp leads created in LeadSquared with their source", "Your sales team messages leads from inside LeadSquared"],
    fields: [
      { key: "LSQ_ACCESS_KEY", label: "Access key", secret: true, required: true, hint: "LeadSquared → My Profile → Settings → API and Webhooks" },
      { key: "LSQ_SECRET_KEY", label: "Secret key", secret: true, required: true },
      { key: "LSQ_API_HOST", label: "API host", required: true, placeholder: "https://api-in21.leadsquared.com", hint: "On the same page — it depends on your LeadSquared region." },
    ],
  },
  {
    id: "hubspot", name: "HubSpot", category: "crm", color: "#FF7A59", logo: "/integrations/hubspot.svg", availability: "next",
    blurb: "WhatsApp leads and conversation notes in your HubSpot contacts.",
    gives: ["New WhatsApp leads created as HubSpot contacts", "Conversation notes on the contact's timeline"],
    pending: "HubSpot retired paste-a-token private apps this month; its replacement (Service Keys) is still in beta. Next wave, once it settles.",
  },
  {
    id: "zoho_crm", name: "Zoho CRM", category: "crm", color: "#E42527", logo: "/integrations/zoho_crm.svg", availability: "next",
    blurb: "WhatsApp leads and conversation notes in Zoho CRM.",
    gives: ["Leads created or updated by phone", "Conversation notes on the lead"],
    pending: "Zoho requires Mindbird to register an OAuth app (self-serve, no review). Next wave.",
  },
  {
    id: "pipedrive", name: "Pipedrive", category: "crm", color: "#1A1A1A", logo: "/integrations/pipedrive.png", availability: "available",
    blurb: "Every new lead as a Pipedrive person, with a note when a chat needs your team.",
    gives: [
      "New leads added as persons — found by phone first, so nobody is added twice",
      "A note on the person when the assistant hands a chat to your team, or they opt out",
      "WhatsApp and lead-form leads always; Instagram, Messenger and website chats when the person has shared a phone number",
    ],
    docsUrl: "https://pipedrive.readme.io/docs/how-to-find-the-api-token",
    showsWebhookUrl: false,
    sends: ["lead.created", "chat.escalated", "contact.opted_out"],
    fields: [
      { key: "apiToken", label: "API token", secret: true, required: true, hint: "Pipedrive → your profile picture → Personal preferences → API → copy your personal API token." },
    ],
  },
  {
    id: "freshsales", name: "Freshsales", category: "crm", color: "#FF5A2C", logo: "/integrations/freshsales.png", availability: "available",
    blurb: "Every new lead as a Freshsales contact, with a note when a chat needs your team.",
    gives: [
      "New leads added as contacts, matched on mobile number",
      "A note on the contact when the assistant hands a chat to your team, or they opt out",
      "WhatsApp and lead-form leads always; Instagram, Messenger and website chats when the person has shared a phone number",
    ],
    docsUrl: "https://developers.freshworks.com/crm/api/#authentication",
    showsWebhookUrl: false,
    sends: ["lead.created", "chat.escalated", "contact.opted_out"],
    fields: [
      { key: "domain", label: "Bundle alias", required: true, placeholder: "yourcompany.myfreshworks.com", hint: "Freshsales → your profile picture → Settings → API Settings → Bundle alias." },
      { key: "apiKey", label: "API key", secret: true, required: true, hint: "Same page, under \"Your API key\"." },
    ],
  },

  // ── Automation tools ──────────────────────────────────────────────────────
  {
    id: "webhook", name: "Webhooks (Zapier, Make, Pabbly, n8n)", category: "automation", color: "#FF4A00", logo: "/integrations/webhook.svg", availability: "available",
    blurb: "Connect any app that can send a webhook: Zapier, Make, Pabbly Connect, n8n, your website form or your own system.",
    gives: ["Greet a new lead on WhatsApp seconds after they fill any form", "Send a message whenever another tool says something happened", "Every person who comes in lands in Contacts, tagged"],
    fields: [
      { key: "eventName", label: "Event name", placeholder: "lead", hint: "What this source sends, e.g. lead, signup, enquiry. A payload with its own \"event\" field overrides it." },
      { key: "phonePath", label: "Phone field (optional)", placeholder: "phone", hint: "Only if the phone is not in a field called phone, mobile or whatsapp. Nested: lead.mobile" },
      { key: "namePath", label: "Name field (optional)", placeholder: "name" },
      TAGS_FIELD("Webhook lead"), COUNTRY_FIELD,
    ],
    steps: [
      "Copy the webhook URL above.",
      "In Zapier / Make / Pabbly, add a \"Webhook — POST\" step (or set your form's webhook) and paste the URL.",
      "Send JSON or form fields, including the person's phone number. Name and email are optional.",
      "Every field you send can go into your message as {{payload.field_name}}.",
    ],
    events: [
      { key: "webhook.lead", label: "A webhook arrives (event: lead)", suggestion: "Welcome the lead and share the next step", fields: [NAME, p("source", "Any field you send, e.g. source", "Website")] },
    ],
  },

  // ── Team alerts ───────────────────────────────────────────────────────────
  {
    id: "slack", name: "Slack", category: "team", color: "#4A154B", logo: "/integrations/slack.svg", availability: "available",
    blurb: "Alert your team in Slack when a new lead arrives, a chat needs a person, or someone opts out.",
    gives: [
      "A message in your channel for every new lead, with their first message",
      "An alert the moment the assistant hands a chat to your team",
      "Each alert links straight back to Mindbird",
    ],
    docsUrl: "https://api.slack.com/messaging/webhooks",
    showsWebhookUrl: false,
    sends: ["lead.created", "chat.escalated", "contact.opted_out"],
    fields: [
      { key: "webhookUrl", label: "Slack webhook URL", secret: true, required: true, placeholder: "https://hooks.slack.com/services/…", hint: "In Slack: create an app at api.slack.com/apps → Incoming Webhooks → Add New Webhook → pick the channel → copy the URL." },
    ],
  },
  {
    id: "meta_conversions", name: "Meta Ads conversions", category: "leads", color: "#0866FF", logo: "/integrations/meta_lead_ads.svg", availability: "available",
    blurb: "Send what happens after the click back to Meta, so your campaigns learn which leads become customers and find more of them.",
    gives: [
      "Leads from Click-to-WhatsApp ads: tell Meta when a chat becomes a qualified lead or a sale",
      "Leads from Facebook and Instagram lead forms: tell Meta each stage the lead reaches",
      "Leads who clicked a Meta ad to your website: matched by their click and a hashed email or phone",
      "Each lead is sent once per stage, and every send is kept in the log with Meta's answer",
    ],
    docsUrl: "https://developers.facebook.com/documentation/ads-commerce/conversions-api/business-messaging",
    showsWebhookUrl: false,
    sends: ["lead.stage_changed", "lead.created"],
    fields: [
      { key: "datasetId", label: "Dataset ID", placeholder: "1234567890123456", hint: "Meta Events Manager, Data sources: the number under your dataset's name. Leave empty to have Mindbird find it from your WhatsApp Business Account ID." },
      { key: "accessToken", label: "Access token", secret: true, required: true, placeholder: "EAAB…", hint: "A system-user token with access to that dataset. Create it in Events Manager, Settings." },
      { key: "wabaId", label: "WhatsApp Business Account ID", placeholder: "1234567890123456", hint: "Needed for Click-to-WhatsApp ads. In WhatsApp Manager, or your Meta Business settings." },
      { key: "stageMap", label: "Stages to send", placeholder: "Qualified = QualifiedLead, Enrolled = Purchase", hint: "Your stage name = Meta event name. For WhatsApp ads Meta accepts only its own names: QualifiedLead, LeadSubmitted, Purchase and a few more. Lead forms take any label." },
      { key: "purchaseValue", label: "Value of a sale (optional)", placeholder: "20000", hint: "Sent with Purchase events when no amount is known." },
      { key: "currency", label: "Currency", placeholder: "INR", hint: "Three letters. INR for India, AED for the UAE." },
    ],
  },
  {
    id: "google_ads_conversions", name: "Google Ads conversions", category: "leads", color: "#4285F4", logo: "/integrations/google_ads.svg", availability: "available",
    blurb: "Record the leads who came from your Google ads as conversions when they qualify or buy, so Google's bidding learns what a good click looks like.",
    gives: [
      "A conversion in Google Ads when a lead from a Google ad reaches a stage you choose",
      "Matched by the ad click, with a hashed email and phone where we have them",
      "Each lead is recorded once per stage, with every send kept in the log",
    ],
    docsUrl: "https://developers.google.com/data-manager/api/devguides/events/google-ads/offline/send-events",
    showsWebhookUrl: false,
    sends: ["lead.stage_changed"],
    fields: [
      { key: "customerId", label: "Google Ads customer ID", required: true, placeholder: "123-456-7890", hint: "The 10-digit number at the top of Google Ads." },
      { key: "loginCustomerId", label: "Manager account ID (optional)", placeholder: "098-765-4321", hint: "Only if you reach this account through a manager (MCC) account." },
      { key: "stageMap", label: "Stages to record", required: true, placeholder: "Qualified = 123456789, Enrolled = 987654321", hint: "Your stage name = the ID of an 'Import from clicks' conversion action (Google Ads, Goals, Conversions)." },
      { key: "clientId", label: "OAuth client ID", required: true, placeholder: "…apps.googleusercontent.com", hint: "From a Google Cloud project with the Data Manager API enabled." },
      { key: "clientSecret", label: "OAuth client secret", secret: true, required: true },
      { key: "refreshToken", label: "Refresh token", secret: true, required: true, hint: "Issued to a Google user with access to the Ads account, for the scope https://www.googleapis.com/auth/datamanager." },
      { key: "conversionValue", label: "Value of a conversion (optional)", placeholder: "20000" },
      { key: "currency", label: "Currency", placeholder: "INR" },
      { key: "adUserDataConsent", label: "Consent for ad measurement", placeholder: "granted", hint: "Type granted if your leads agreed to their data being used for ad measurement, denied if not. Leave empty if you have not asked." },
      { key: "validateOnly", label: "Test mode", placeholder: "no", hint: "Type yes to have Google check each conversion without saving it." },
    ],
  },
];

export const CATALOG_BY_ID = new Map(CATALOG.map(c => [c.id, c]));

/** Tools that run on a Mindbird connector (not built-ins like LeadSquared, not "next"). */
export const CONNECTABLE = new Set(CATALOG.filter(c => c.availability === "available").map(c => c.id));

/** The catalogue entry an event key belongs to: "shopify.order_created" → shopify. */
export function entryForEvent(eventKey: string): CatalogEntry | undefined {
  return CATALOG_BY_ID.get(eventKey.split(".")[0]);
}
