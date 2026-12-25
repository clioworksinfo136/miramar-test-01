import type { ReactNode } from "react";
import { Authenticator, Heading, Image, View } from "@aws-amplify/ui-react";
import "@aws-amplify/ui-react/styles.css";
import "./AuthGate.css";

/**
 * The sign-in wall. Its children are a function, so the app underneath is
 * not built at all until someone is signed in.
 *
 * Sign-up is open: anyone can create an account with an email address and
 * confirm it with the code Cognito sends. The user pool, defined in
 * amplify/auth/resource.ts, is what actually decides that.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  return (
    <div className="auth-gate">
      <Authenticator
        components={{
          Header() {
            return (
              <View className="auth-gate__header">
                <Image
                  className="auth-gate__logo"
                  alt="City of Miramar"
                  src="/miramar-logo.png"
                />
                <Heading className="auth-gate__title" level={1}>
                  West WTP Capacity Expansion and Updates - Offsite Pipeline
                </Heading>
                <hr className="auth-gate__rule" />
              </View>
            );
          },
          Footer() {
            return (
              <View className="auth-gate__footer">
                West WTP Capacity Expansion and Updates - Offsite Pipeline. Authorized use only.
              </View>
            );
          },
        }}
      >
        {() => <>{children}</>}
      </Authenticator>
    </div>
  );
}
