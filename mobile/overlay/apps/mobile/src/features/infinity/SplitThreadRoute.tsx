import { useIsFocused, useNavigation } from "@react-navigation/native";
import { useCallback, useMemo, type ComponentProps } from "react";
import { View } from "react-native";

import { useMobileNavigationTheme } from "../../lib/useMobileNavigationTheme";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import { useSidebarToggle } from "../layout/useSidebarToggle";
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
  const sidebarToggle = useSidebarToggle();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const goBack = useAndroidWorkspaceBack();
  const { colors } = useMobileNavigationTheme();

  const active = useMemo(
    () => ({ environmentId, threadId }),
    [environmentId, threadId],
  );

  const containerStyle = useMemo(
    () => ({
      flex: 1,
      backgroundColor: colors.background,
      paddingTop: 0,
    }),
    [colors.background],
  );

  const handleSelect = useCallback(
    (thread: { environmentId: string; threadId: string }) => {
      navigation.setParams({
        environmentId: thread.environmentId,
        threadId: thread.threadId,
        inspector: undefined,
        prompt: undefined,
      });
    },
    [navigation],
  );

  const renderThread = useCallback(
    (
      thread: { environmentId: string; threadId: string },
      embedded: boolean,
      openThread: (target: { environmentId: string; threadId: string }) => void,
    ) =>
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
      ),
    [layout.usesSplitView, goBack, navigation, screen],
  );

  return (
    <View style={containerStyle}>
      <MobileSplitWorkspace
        expanded={layout.usesSplitView}
        focused={focused}
        active={active}
        colors={colors}
        sidebarToggle={sidebarToggle}
        onBack={goBack}
        onSelect={handleSelect}
        renderThread={renderThread}
      />
    </View>
  );
}
