package com.inmirror.adskip;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 映屏去广告助手：轻量无障碍服务。
 *
 * 只在阅读类应用（番茄小说、掌阅、起点等）位于前台时工作，周期性扫描当前界面，
 * 找到开屏 / 插屏广告上的「跳过」「跳过广告」「关闭广告」等按钮并自动点击，
 * 让阅读过程不再被全屏广告打断。不读取、不保存、不上传任何界面内容。
 */
public class AdSkipService extends AccessibilityService {
    private static final String TAG = "InMirrorAdSkip";

    /** 只在这些阅读类应用里生效（包名白名单）。 */
    private static final Set<String> PACKAGES = new HashSet<String>(Arrays.asList(
        "com.dragon.read",        // 番茄小说
        "com.readunion.ireader",  // 掌阅
        "com.qidian.QDReader"     // 起点读书
    ));

    private static final long SCAN_INTERVAL_MS = 450L;
    private static final long CLICK_INTERVAL_MS = 380L;
    private static final int MAX_NODES = 2500;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private boolean running = false;
    private long lastClickAt = 0L;
    private long lastSkipSeenAt = 0L;

    private final Runnable periodicScan = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            try {
                scan();
            } catch (Throwable t) {
                Log.w(TAG, "scan failed", t);
            }
            handler.postDelayed(this, SCAN_INTERVAL_MS);
        }
    };

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        running = true;
        Log.i(TAG, "service connected");
        handler.post(periodicScan);
    }

    @Override
    public void onDestroy() {
        running = false;
        handler.removeCallbacksAndMessages(null);
        Log.i(TAG, "service destroyed");
        super.onDestroy();
    }

    @Override
    public void onInterrupt() {
        // nothing to do
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (!running || event == null) return;
        CharSequence pkg = event.getPackageName();
        if (pkg == null || !PACKAGES.contains(pkg.toString())) return;
        int type = event.getEventType();
        if (type == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
                || type == AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED
                || type == AccessibilityEvent.TYPE_WINDOWS_CHANGED) {
            scheduleScan();
        }
    }

    private boolean scanScheduled = false;

    private void scheduleScan() {
        if (scanScheduled) return;
        scanScheduled = true;
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                scanScheduled = false;
                if (!running) return;
                try {
                    scan();
                } catch (Throwable t) {
                    Log.w(TAG, "scan failed", t);
                }
            }
        }, 60L);
    }

    private void scan() {
        AccessibilityNodeInfo activeRoot = null;
        try {
            activeRoot = getRootInActiveWindow();
        } catch (Throwable ignored) {
            // fall through
        }

        boolean allowedActive = isAllowed(activeRoot);
        if (allowedActive) {
            if (scanRoot(activeRoot)) return;
        }

        // 广告窗口有时是独立窗口（弹层 / 新 Activity），逐个窗口扫描同包名的根节点。
        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            if (windows != null) {
                for (int i = 0; i < windows.size(); i++) {
                    AccessibilityWindowInfo w = windows.get(i);
                    if (w == null) continue;
                    AccessibilityNodeInfo root = null;
                    try {
                        root = w.getRoot();
                    } catch (Throwable ignored) {
                        // ignore
                    }
                    if (root == null || root == activeRoot) continue;
                    if (!isAllowed(root)) continue;
                    if (scanRoot(root)) return;
                }
            }
        } catch (Throwable ignored) {
            // some ROMs restrict window list
        }
    }

    private static boolean isAllowed(AccessibilityNodeInfo root) {
        if (root == null) return false;
        CharSequence pkg = root.getPackageName();
        return pkg != null && PACKAGES.contains(pkg.toString());
    }

    private boolean scanRoot(AccessibilityNodeInfo root) {
        List<AccessibilityNodeInfo> hits = new ArrayList<AccessibilityNodeInfo>();
        collect(root, hits, 0, new int[]{0});
        if (hits.isEmpty()) return false;
        long now = System.currentTimeMillis();
        if (now - lastClickAt < CLICK_INTERVAL_MS) return true;
        for (int i = 0; i < hits.size(); i++) {
            if (clickSkip(hits.get(i), now)) return true;
        }
        return false;
    }

    private void collect(AccessibilityNodeInfo node, List<AccessibilityNodeInfo> hits, int depth, int[] counter) {
        if (node == null || depth > 45 || counter[0] > MAX_NODES) return;
        counter[0]++;
        if (isSkipNode(node)) {
            hits.add(node);
            // 已经找到就继续找同层级的其它候选（通常只有一个）
        }
        int count = 0;
        try {
            count = node.getChildCount();
        } catch (Throwable ignored) {
            count = 0;
        }
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
            } catch (Throwable ignored) {
                // ignore
            }
            if (child != null) collect(child, hits, depth + 1, counter);
        }
    }

    private static boolean isSkipNode(AccessibilityNodeInfo node) {
        if (node == null) return false;
        CharSequence text = node.getText();
        CharSequence desc = node.getContentDescription();
        return matchesSkipLabel(text) || matchesSkipLabel(desc);
    }

    static boolean matchesSkipLabel(CharSequence cs) {
        if (cs == null) return false;
        String t = cs.toString().trim();
        if (t.isEmpty() || t.length() > 16) return false;
        // 「跳过」「跳过广告」「跳过 3」「3s 跳过」「跳过 3s」「跳过片头广告」等
        if (t.contains("跳过")) {
            // 阅读器里偶尔有「跳过本章/跳过此章」之类的正文操作，不要误点
            if (t.contains("本章") || t.contains("此章") || t.contains("章节")) return false;
            return true;
        }
        if (t.equals("关闭广告") || t.equals("关闭此广告") || t.equals("关闭视频广告")
                || t.equals("关闭广告视频") || t.equals("关闭推广") || t.equals("关闭推广内容")
                || t.equals("跳过广告视频")) {
            return true;
        }
        // 激励视频广告结束页的按钮
        if (t.equals("放弃奖励") || t.equals("残忍离开") || t.equals("不看了") || t.equals("放弃福利")) {
            return true;
        }
        return false;
    }

    private boolean clickSkip(AccessibilityNodeInfo node, long now) {
        Rect rect = new Rect();
        try {
            node.getBoundsInScreen(rect);
        } catch (Throwable ignored) {
            return false;
        }
        if (rect.width() <= 0 || rect.height() <= 0) return false;

        String label = "";
        if (node.getText() != null) label = node.getText().toString();
        else if (node.getContentDescription() != null) label = node.getContentDescription().toString();
        lastClickAt = now;
        lastSkipSeenAt = now;
        Log.i(TAG, "skip click: [" + label + "] at " + rect.toShortString());

        // 1) 节点自身或最近的可点击祖先执行 ACTION_CLICK
        AccessibilityNodeInfo cur = node;
        for (int i = 0; cur != null && i < 5; i++) {
            try {
                if (cur.isClickable() && cur.isEnabled() && cur.isVisibleToUser()) {
                    if (cur.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true;
                }
            } catch (Throwable ignored) {
                // ignore
            }
            try {
                cur = cur.getParent();
            } catch (Throwable ignored) {
                cur = null;
            }
        }

        // 2) 退化为在按钮中心模拟一次点击手势
        try {
            Path path = new Path();
            path.moveTo(rect.exactCenterX(), rect.exactCenterY());
            GestureDescription gesture = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(path, 0L, 55L))
                .build();
            return dispatchGesture(gesture, null, null);
        } catch (Throwable t) {
            Log.w(TAG, "gesture click failed", t);
            return false;
        }
    }
}
