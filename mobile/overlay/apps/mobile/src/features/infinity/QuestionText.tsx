import { createContext, useContext, useEffect, useState } from "react";
import { Alert, Linking } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { questionParts } from "./questionLinks";
import { elapsed } from "./attention";

export const ThreadLink = createContext<
  (params: { environmentId: string; threadId: string }) => void
>(() => {});

export function QuestionText({ children, className }: { children?: string; className?: string }) {
  const navigate = useContext(ThreadLink);
  return (
    <Text className={className} selectable>
      {questionParts(children ?? "").map(({ text, href }, index) => {
        if (!href) return text;
        const thread = href.toLowerCase().startsWith("t3-thread:") ? parseT3ThreadHref(href) : null;
        if (thread && !thread.ok) return text;
        return (
          <Text
            key={index}
            accessibilityRole="link"
            className="text-primary-text underline"
            onPress={(event) => {
              event.stopPropagation();
              if (thread?.ok)
                navigate({ environmentId: thread.environmentId, threadId: thread.threadId });
              else void Linking.openURL(href).catch(() => Alert.alert("Could not open link", href));
            }}
          >
            {text}
          </Text>
        );
      })}
    </Text>
  );
}

export function Asked({ at, exact = false }: { at?: string; exact?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const date = new Date(at);
  const label = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" });
  const age = now - date.getTime() < 60_000 ? "just now" : elapsed(at, now).split(" ")[0] + " ago";
  return (
    <Text className="text-xs text-foreground-muted" accessibilityLabel={"Asked " + label}>
      Asked {age}
      {exact ? " · " + label : ""}
    </Text>
  );
}
