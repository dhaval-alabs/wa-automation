// The signup gate.
//
// A server component so the decision is made before anything renders. The flag
// lives in one place — the server — rather than being mirrored into a
// NEXT_PUBLIC_ variable that can drift out of step with the endpoints and leave
// a working form in front of a closed API.

import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { signupOpen } from "@/lib/signup";
import { SignupForm } from "./_form";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Start on Mindbird",
  description: "Create a WhatsApp workspace for your business",
};

export default function SignupPage() {
  if (signupOpen()) return <SignupForm />;

  // Closed, and said plainly. A form that submits into a 403 is worse than a
  // sentence explaining there is nothing to submit yet.
  return (
    <main className="min-h-screen flex items-center justify-center px-4 bg-canvas">
      <div className="w-full max-w-sm text-center space-y-4">
        <div className="w-12 h-12 mx-auto rounded-control bg-gradient-to-br from-brand-600 to-brand-900 flex items-center justify-center">
          <MessageSquare className="w-6 h-6 text-white" />
        </div>
        <div>
          <h1 className="text-xl font-bold text-ink-900">Mindbird isn&apos;t open for signups yet</h1>
          <p className="text-sm text-ink-600 mt-1">
            We&apos;re onboarding businesses one at a time for now. Get in touch and we&apos;ll set you up.
          </p>
        </div>
        <Link href="/login" className="inline-block text-sm text-brand-700 font-semibold">
          Already have an account? Sign in
        </Link>
      </div>
    </main>
  );
}
