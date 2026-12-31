import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useState, type ComponentProps } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMobileNavigationTheme } from "../../lib/useMobileNavigationTheme";
import { useDestinationThreadShells } from "../../state/entities";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useAndroidWorkspaceBack } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { ThreadRouteScreen } from "../threads/ThreadRouteScreen";
import { InspectorContentScope } from "../threads/thread-inspector-preview";
import { ThreadPreviewRoute } from "../threads/thread-preview-route";
import { MobileSplitWorkspace } from "./MobileSplitWorkspace";
import { WorkspaceThreadSelectionContext } from "./workspace-thread-selection";

type Props = ComponentProps<typeof ThreadRouteScreen>;

// Only the primary stack route gets split controls. Inspector, file and draft routes
// keep their own navigation, and a pane can never recursively spawn a workspace.
export function SplitThreadRoute(props: Props) {
  const { environmentId, threadId, draft } = props.route.params ?? {};
  if (draft || !environmentId || !threadId) return <ThreadRouteScreen {...props} />;
  return <LiveWorkspace screen={props} environmentId={environmentId} threadId={threadId} />;
}

function LiveWorkspace({
  screen,
  environmentId,
  threadId,
}: {
  screen: Props;
  environmentId: string;
  threadId: string;
}) {
  const { layout } = useAdaptiveWorkspaceLayout();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const goBack = useAndroidWorkspaceBack();
  const { colors } = useMobileNavigationTheme();
  const insets = useSafeAreaInsets();
  const shells = useDestinationThreadShells();
  const [multi, setMulti] = useState(false);
  return (
    <View
      style={{
        flex: 1,
        backgroundColor: colors.card,
        paddingTop: layout.usesSplitView && multi ? insets.top : 0,
      }}
    >
      <MobileSplitWorkspace
        expanded={layout.usesSplitView}
        focused={focused}
        active={{ environmentId, threadId }}
        colors={colors}
        onBack={goBack}
        onMultiChange={setMulti}
        choices={shells
          .filter((t) => t.archivedAt === null)
          .map((t) => ({
            environmentId: t.environmentId,
            threadId: t.id,
            title: t.title,
          }))}
        onSelect={(thread) =>
          navigation.setParams({
            environmentId: thread.environmentId,
            threadId: thread.threadId,
            inspector: undefined,
            prompt: undefined,
          })
        }
        renderThread={(thread, embedded, openThread) =>
          embedded ? (
            <WorkspaceThreadSelectionContext value={openThread}>
              <InspectorContentScope>
                <ThreadPreviewRoute {...thread}>
                  {(route) => (
                    <ThreadRouteScreen
                      route={route}
                      inspectorPresentation={{
                        ...(layout.usesSplitView ? {} : { onBack: goBack }),
                        onMaximize: () => navigation.navigate("ThreadInspectorFullscreen", thread),
                      }}
                    />
                  )}
                </ThreadPreviewRoute>
              </InspectorContentScope>
            </WorkspaceThreadSelectionContext>
          ) : (
            <ThreadRouteScreen {...screen} />
          )
        }
      />
    </View>
  );
}
