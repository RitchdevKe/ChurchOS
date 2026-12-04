import { signOutAction } from "@/lib/auth/actions";

/** Lets someone stuck at the MFA step sign out and use a different account. */
export function SwitchAccount() {
  return (
    <form action={signOutAction} className="mt-4 text-center">
      <button type="submit" className="text-sm font-semibold text-ice/70 underline-offset-4 hover:text-white hover:underline">
        Use a different account
      </button>
    </form>
  );
}
