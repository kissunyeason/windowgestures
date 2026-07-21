/* extension.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import Shell from 'gi://Shell';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

// Window edge action
const WindowEdgeAction = {
    NONE: 0,                    // No action
    WAIT_GESTURE: 0x01,         // Wait for gesture flag
    MOVE: 0x02,                 // Move flag
    RESIZE: 0x04,               // Resize flag

    GESTURE_LEFT: 0x10,         // Gesture Left
    GESTURE_RIGHT: 0x20,        // Gesture Right
    GESTURE_UP: 0x40,           // Gesture Up
    GESTURE_DOWN: 0x80,         // Gesture Down

    GESTURE_UP_LEFT: 0x100,     // Gesture Up Left
    GESTURE_UP_RIGHT: 0x200,    // Gesture Up Right

    GESTURE_HORIZONTAL: 0x400,  // Non-Window Gestures
    GESTURE_VERTICAL: 0x800,

    RESIZE_LEFT: 0x1000,        // Resize Flags
    RESIZE_RIGHT: 0x2000,
    RESIZE_TOP: 0x4000,
    RESIZE_BOTTOM: 0x8000,

    MOVE_SNAP_TOP: 0x10000,     // Snap Flags
    MOVE_SNAP_LEFT: 0x20000,
    MOVE_SNAP_RIGHT: 0x40000

};

// Window Blacklist Classes
const WindowClassBlacklist = [
    "gjs"
];

// Manager Class
class Manager {

    // Init Extension
    constructor(ext) {
        // Get settings
        this._settings = ext.getSettings();

        // Allocate all cleanup containers before connecting signals. This
        // keeps disable() safe even if a later initialization step fails.
        this._actionWidgets = {};
        this._ownedUiActors = new Set();
        this._touchedWindowActors = new Set();
        this._temporarilyStuckWindows = new Set();
        this._actionWindowOverride = null;
        this._swipeMods = [];
        this._gestureCallbackID = 0;

        // Gestures are hooked by WGS
        this._hooked = false;

        // Create virtual devices
        const seat = Clutter.get_default_backend().get_default_seat();
        this._virtualTouchpad = seat.create_virtual_device(
            Clutter.InputDeviceType.POINTER_DEVICE
        );
        this._virtualKeyboard = seat.create_virtual_device(
            Clutter.InputDeviceType.KEYBOARD_DEVICE
        );

        // Desktop Theme Setting
        this._isettings = new Gio.Settings({
            schema: 'org.gnome.desktop.interface'
        });

        // Init variables - keep enable() clean
        this._clearVars();

        // Capture Touchpad Event
        this._gestureCallbackID = global.stage.connect(
            'captured-event::touchpad',
            this._touchpadEvent.bind(this)
        );

        // init 3 or 4 fingers config support
        this._initFingerCountFlip();
    }

    // Clear potentially running timeout/interval
    destroyTimers() {
        if (this._holdTo) {
            // hold waiter
            clearTimeout(this._holdTo);
            this._holdTo = null;
        }
        if (this._actionWidgets?.resetWinlist) {
            // Alt+Tab timeout
            clearTimeout(this._actionWidgets.resetWinlist);
            this._actionWidgets.resetWinlist = null;
        }
        if (this._keyRepeatInterval) {
            // Key repeat interval
            clearInterval(this._keyRepeatInterval);
            this._keyRepeatInterval = null;
        }
        if (this._flingInterval) {
            // Kinetic interval
            clearInterval(this._flingInterval);
            this._flingInterval = null;
        }
        if (this._maximizeRetryTimeout) {
            clearTimeout(this._maximizeRetryTimeout);
            this._maximizeRetryTimeout = 0;
        }
        this._velocityFlingQueue = [];
        if (this._actionWidgets?.tilerHider) {
            clearTimeout(this._actionWidgets.tilerHider);
            this._actionWidgets.tilerHider = null;
        }
    }

    // Cleanup Extension
    destroy() {
        // Stop callbacks first so they cannot recreate visual state while the
        // extension is being disabled.
        this.destroyTimers();

        // Restore default GNOME gestures before disconnecting our own handler.
        this._restoreFingerCountFlip();

        if (this._gestureCallbackID) {
            try {
                global.stage.disconnect(this._gestureCallbackID);
            }
            catch (e) {
                // The stage may already have removed the handler while the
                // session is shutting down.
            }
            this._gestureCallbackID = 0;
        }

        this._cleanupVisualState();

        // Cleanup virtual devices
        this._virtualTouchpad = null;
        this._virtualKeyboard = null;

        // Cleanup all variables
        this._clearVars();
        this._actionWidgets = null;
        this._isettings = null;
        this._settings = null;
        this._ShaderClass = null;
    }

    // Initialize variables
    _clearVars() {
        // Target window to manage
        this._targetWindow = null;

        // Mouse start position
        this._startPos = {
            x: 0, y: 0
        };

        // Mouse start position
        this._movePos = {
            x: 0, y: 0
        };

        // Monitor Id
        this._monitorId = 0;

        // Monitor Workarea
        this._monitorArea = null;

        // Starting Window Area
        this._startWinArea = null;

        // Edge Action
        this._edgeAction = WindowEdgeAction.NONE;
        this._edgeGestured = 0;
        this._swipeIsWin = false;
        this._isActiveWin = false;
        this._moveCandidate = false;
        this._appliedMovePos = { x: 0, y: 0 };
        this._tapHold = 0;
        this._tapHoldWin = null;
        this._tapHoldTick = 0;

        // Pinch
        this._gesture = {
            begin: false,
            fingers: 0,
            progress: 0,

            velocity: null,

            action: 0,
            action_id: 0,
            action_cmp: 0
        };

        // Clear window tile preview
        // this._hidePreview();
    }

    _eventTimeUs() {
        // Clutter.VirtualInputDevice requires microseconds, not the
        // millisecond timestamps used by Meta.CURRENT_TIME or event helpers.
        return GLib.get_monotonic_time();
    }

    _trackActor(actor) {
        if (actor) {
            this._touchedWindowActors?.add(actor);
        }
        return actor;
    }

    _untrackActor(actor) {
        if (actor) {
            this._touchedWindowActors?.delete(actor);
        }
    }

    _isTiled(win) {
        return Boolean(win?.isTiled);
    }

    _getUntiledRect(win) {
        const value = win?.untiledRect;
        return value?._rect || value || null;
    }

    _workspaceAnimationController() {
        const controller = Main.wm?._workspaceAnimation;
        if (!controller ||
            typeof controller._switchWorkspaceBegin !== 'function' ||
            typeof controller._switchWorkspaceUpdate !== 'function' ||
            typeof controller._switchWorkspaceEnd !== 'function') {
            return null;
        }
        return controller;
    }

    _cleanupVisualState() {
        try {
            this._hidePreview();
        }
        catch (e) {
            // The compositor may already be shutting down.
        }

        for (const action of Object.values(this._actionWidgets || {})) {
            if (action?.wm && action?.win &&
                typeof action.wm._switchWorkspaceEnd === 'function') {
                try {
                    action.wm._switchWorkspaceEnd(
                        action, 0, action.sid ?? 0);
                }
                catch (e) {
                    // The private animation object may already be gone.
                }
            }
        }

        for (const ui of [...(this._ownedUiActors || [])]) {
            try {
                ui.release?.();
            }
            catch (e) {
                try {
                    ui.destroy?.();
                }
                catch (e2) {
                    // Ignore actors already destroyed by GNOME Shell.
                }
            }
        }
        this._ownedUiActors?.clear();

        for (const actor of this._touchedWindowActors || []) {
            try {
                for (const name of [
                    'opacity', 'scale-x', 'scale-y',
                    'translation-x', 'translation-y'
                ]) {
                    actor.remove_transition?.(name);
                }
                if (actor.get_effect?.('closeindicator')) {
                    actor.remove_effect_by_name('closeindicator');
                }
                actor._windowGesturesFx = null;
                actor.opacity = 255;
                actor.scale_x = 1;
                actor.scale_y = 1;
                actor.translation_x = 0;
                actor.translation_y = 0;
                actor.set_pivot_point?.(0, 0);
            }
            catch (e) {
                // Window actors may disappear while their clients close.
            }
        }
        this._touchedWindowActors?.clear();

        for (const win of this._temporarilyStuckWindows || []) {
            try {
                win.unstick();
            }
            catch (e) {
                // The window may already be unmanaged.
            }
        }
        this._temporarilyStuckWindows?.clear();
    }

    _recoverFromRuntimeError(context, error) {
        console.error(`Window Gestures: ${context}`, error);
        try {
            this.destroyTimers();
            this._cleanupVisualState();
        }
        catch (cleanupError) {
            console.error('Window Gestures: cleanup failed', cleanupError);
        }
        this._actionWidgets = {};
        this._hooked = false;
        this._clearVars();
    }

    // Init 3 or 4 finger count switch mode
    _initFingerCountFlip() {
        // Move 3-4 Finger Gesture
        /*
         * Original Hook Logic From (swap-finger-gestures):
         * https://github.com/icedman/swap-finger-gestures-3-4
         *
         */
        const candidates = [
            Main.overview?._swipeTracker?._touchpadGesture,
            Main.wm?._workspaceAnimation?._swipeTracker?._touchpadGesture,
            Main.overview?._overview?._controls
                ?._workspacesDisplay?._swipeTracker?._touchpadGesture,
            Main.overview?._overview?._controls
                ?._appDisplay?._swipeTracker?._touchpadGesture
        ].filter(g => g && typeof g._handleEvent === 'function');

        this._swipeMods = [];
        for (const gesture of candidates) {
            gesture._newHandleEvent = (actor, event) => {
                // Every tracker receives the same Clutter.Event object. Restore
                // the original getter after each handler so wrappers do not
                // stack and recurse into each other.
                const originalGetFingerCount =
                    event.get_touchpad_gesture_finger_count;
                let patched = false;
                try {
                    const realCount = originalGetFingerCount.call(event);
                    event.get_touchpad_gesture_finger_count = () => {
                        if (this._hooked ||
                            realCount == this._gestureNumFinger()) {
                            return 0;
                        }
                        return realCount >= 3 ? 3 : 0;
                    };
                    patched = true;
                }
                catch (e) {
                    // Some GObject wrappers do not allow replacing methods.
                    return gesture._handleEvent(actor, event);
                }

                try {
                    if (this._hooked) {
                        return Clutter.EVENT_STOP;
                    }
                    return gesture._handleEvent(actor, event);
                }
                finally {
                    if (patched) {
                        try {
                            event.get_touchpad_gesture_finger_count =
                                originalGetFingerCount;
                        }
                        catch (e) {
                        }
                    }
                }
            };

            try {
                global.stage.disconnectObject(gesture);
                global.stage.connectObject(
                    'captured-event::touchpad',
                    gesture._newHandleEvent.bind(gesture),
                    gesture
                );
                this._swipeMods.push(gesture);
            }
            catch (e) {
                // Never leave a native GNOME gesture disconnected if a
                // private tracker changed in a point release.
                try {
                    global.stage.disconnectObject(gesture);
                    global.stage.connectObject(
                        'captured-event::touchpad',
                        gesture._handleEvent.bind(gesture),
                        gesture
                    );
                }
                catch (restoreError) {
                    console.error(
                        'Window Gestures: failed to restore a GNOME tracker',
                        restoreError
                    );
                }
                delete gesture._newHandleEvent;
                console.error(
                    'Window Gestures: failed to wrap a GNOME tracker', e);
            }
        }
    }

    // Restore 3 or 4 finger count switch mode
    _restoreFingerCountFlip() {
        // Restore 3 finger gesture
        this._swipeMods?.forEach((g) => {
            try {
                global.stage.disconnectObject(g);
                global.stage.connectObject(
                    'captured-event::touchpad',
                    g._handleEvent.bind(g),
                    g
                );
                delete g._newHandleEvent;
            }
            catch (e) {
                // Trackers can disappear while GNOME Shell is shutting down.
            }
        });
        this._swipeMods = [];
    }

    // Is dark theme?
    _isDarkTheme() {
        let uit = this._settings.get_int('ui-theme');
        if (uit == 0) {
            return (this._isettings
                .get_string('color-scheme') == 'prefer-dark');
        }
        return (uit == 2);
    }

    // Create UI Indicator
    _createUi(ui_class, x, y, w, h, icon, parent) {
        let ui = new St.Widget({ style_class: ui_class });
        if (this._isDarkTheme()) {
            ui.add_style_class_name("wgs-dark");
        }
        // ui.set_clip_to_allocation(true);
        ui._icon = null;
        ui._parent = parent ? parent : Main.layoutManager.uiGroup;
        if (icon) {
            ui._icon = new St.Icon({
                icon_name: icon,
                style_class: 'wgs-widget-icon'
            });
            ui.add_child(ui._icon);
        }
        ui.set_position(x, y);
        ui.set_size(w, h);
        ui.set_pivot_point(0.5, 0.5);
        ui.viewShow = (prop, duration) => {
            ui.show();
            prop.mode = Clutter.AnimationMode.EASE_OUT_QUAD;
            prop.duration = duration;
            ui.ease(prop);
        };
        ui.viewHide = (prop, duration = 200) => {
            prop.mode = Clutter.AnimationMode.EASE_OUT_QUAD;
            prop.duration = duration;
            prop.onStopped = () => {
                ui.hide();
            };
            ui.ease(prop);
        };
        ui.aniRelease = (progress) => {
            if (!progress) {
                progress = 1.0;
            }
            if (progress > 0.2) {
                ui.ease({
                    opacity: 0,
                    scale_x: 0,
                    scale_y: 0,
                    duration: Math.round(250 * progress),
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                    onStopped: () => {
                        ui.release();
                    }
                });
            }
            else {
                ui.release();
            }
        };
        let released = false;
        ui.release = () => {
            if (released) {
                return;
            }
            released = true;
            this._ownedUiActors?.delete(ui);
            try {
                ui.hide();
                if (ui.get_parent?.()) {
                    ui.get_parent().remove_child(ui);
                }
                if (ui._icon) {
                    if (ui._icon.get_parent?.() === ui) {
                        ui.remove_child(ui._icon);
                    }
                    ui._icon.destroy();
                    ui._icon = null;
                }
                ui.destroy();
            }
            catch (e) {
                // The parent or actor may have been destroyed with a window.
            }
        };
        ui._parent.add_child(ui);
        this._ownedUiActors?.add(ui);
        return ui;
    }

    // Create Shader Effect
    _createShader(type, actor, name) {
        let fx = null;
        try {
            fx = new Clutter.ShaderEffect(
                { shader_type: Clutter.ShaderType.FRAGMENT_SHADER }
            );
            let shader = '';
            if (type == 'close') {
                shader =
                    'color.g *= 1-(0.3*value); ' +
                    'color.b *= 1-(0.34*value); ';
            }
            else {
                shader = 'color.rgb *= 1.0-value; ';
            }
            fx.set_shader_source(
                'uniform sampler2D tex; ' +
                'uniform float value; ' +
                'void main() { ' +
                'vec4 color=texture2D(tex,cogl_tex_coord_in[0].st);' +
                shader +
                'cogl_color_out = color * cogl_color_in;}'
            );
            fx.set_uniform_value('tex', 0);
            fx.setValue = function (v) {
                fx?.set_uniform_value('value', v);
            };
            if (actor) {
                actor._windowGesturesFx?.release?.();
                fx._fxname = name;
                actor._windowGesturesFx = fx;
                if (actor.get_effect(name)) {
                    actor.remove_effect_by_name(name);
                }
                actor.add_effect_with_name(name, fx);
            }
            fx.release = () => {
                if (actor) {
                    try {
                        const current = actor._windowGesturesFx;
                        if (current?._fxname && actor.get_effect?.(current._fxname)) {
                            actor.remove_effect_by_name(current._fxname);
                        }
                        actor._windowGesturesFx = null;
                    }
                    catch (e) {
                        // The window actor may already be destroyed.
                    }
                    actor = null;
                }
                fx = null;
            };
            return fx;
        }
        catch (e) {
            try {
                fx?.release?.();
            }
            catch (e2) {
            }
            return null;
        }
    }

    // Velocity functions
    _velocityInit() {
        return { data: [] };
    }
    _velocityTrim(vel) {
        const thresholdTime = this._tick() - 150;
        vel.data = vel.data.filter(sample => sample.time >= thresholdTime);
    }
    _velocityAppend(vel, value) {
        this._velocityTrim(vel);
        vel.data.push({
            time: this._tick(),
            value: Math.abs(value),
        });
    }
    _velocityCalc(vel) {
        this._velocityTrim(vel);
        if (vel.data.length < 2) {
            return 0;
        }
        const first = vel.data[0];
        const last = vel.data[vel.data.length - 1];
        const period = last.time - first.time;
        if (period <= 0) {
            return 0;
        }
        return (last.value - first.value) / period;
    }
    _velocityFlingHandler(me) {
        if (!me._velocityFlingQueue?.length) {
            clearInterval(me._flingInterval);
            me._flingInterval = 0;
            return;
        }
        const now = me._velocityFlingQueue[0];
        const tick = me._tick();
        const elapsed = Math.max(1, Math.min(32, tick - now.lastTick));
        now.lastTick = tick;
        now.target += now.v * elapsed;
        now.v *= Math.pow(0.92, elapsed / 16);
        now.n++;

        let clearIt = false;
        if (me._velocityFlingQueue.length !== 1) {
            now.cb(1, Math.min(now.target, now.max));
            clearIt = true;
        }
        else if (now.target >= now.max || now.n >= now.maxframe ||
            now.v <= 0.00001) {
            now.target = Math.min(now.target, now.max);
            now.cb(1, now.target);
            clearIt = true;
        }
        else {
            now.cb(0, now.target);
        }
        if (clearIt) {
            me._velocityFlingQueue.shift();
        }
    }
    _velocityFling(vel, curr, max, maxframe, cb) {
        if (typeof cb !== 'function') {
            return;
        }
        if (!Number.isFinite(vel) || vel <= 0) {
            cb(1, curr);
            return;
        }
        if (!this._velocityFlingQueue) {
            this._velocityFlingQueue = [];
        }
        this._velocityFlingQueue.push({
            target: curr,
            v: vel,
            max,
            maxframe,
            cb,
            n: 0,
            lastTick: this._tick(),
        });
        if (!this._flingInterval) {
            this._flingInterval = setInterval(
                this._velocityFlingHandler, 8, this
            );
        }
    }
    _tick() {
        return GLib.get_monotonic_time() / 1000;
    }

    _isWindowBlacklist(win) {
        if (!win) {
            return true;
        }
        if (win.get_window_type() === Meta.WindowType.DESKTOP) {
            return true;
        }
        const wmClass = win.get_wm_class?.();
        return Boolean(wmClass && WindowClassBlacklist.includes(wmClass));
    }

    // GNOME 50 exposes get_maximize_flags()/is_maximized(); keep an old-API
    // fallback so the same source also works on earlier supported shells.
    _getMaximizeFlags(win) {
        if (!win) {
            return 0;
        }
        if (typeof win.get_maximize_flags === 'function') {
            return win.get_maximize_flags();
        }
        if (typeof win.get_maximized === 'function') {
            return win.get_maximized();
        }
        return win.is_maximized?.() ? Meta.MaximizeFlags.BOTH : 0;
    }

    _isWindowMaximized(win) {
        if (!win) {
            return false;
        }
        if (typeof win.is_maximized === 'function') {
            return win.is_maximized();
        }
        const flags = this._getMaximizeFlags(win);
        return (flags & Meta.MaximizeFlags.BOTH) === Meta.MaximizeFlags.BOTH;
    }

    _getActionWindow() {
        return this._actionWindowOverride || this._targetWindow ||
            global.display.get_focus_window();
    }

    _scheduleMaximize(win) {
        if (!win || typeof win.maximize !== 'function') {
            return false;
        }
        if (typeof win.can_maximize === 'function' && !win.can_maximize()) {
            return false;
        }

        const maximizeDirect = () => {
            try {
                if (!win.has_focus?.()) {
                    win.activate(Meta.CURRENT_TIME);
                }
                win.raise?.();
                win.maximize(Meta.MaximizeFlags.BOTH);
                return true;
            }
            catch (e) {
                console.error('Window Gestures: maximize failed', e);
                return false;
            }
        };

        // Try once immediately and once after the touchpad END event has fully
        // unwound. Some Mutter paths ignore a state change made during a grab.
        maximizeDirect();
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            maximizeDirect();
            return GLib.SOURCE_REMOVE;
        });

        // Last-resort fallback: invoke GNOME's built-in Super+Up maximize
        // binding, but only if the API calls above still have not taken effect.
        if (this._maximizeRetryTimeout) {
            clearTimeout(this._maximizeRetryTimeout);
        }
        this._maximizeRetryTimeout = setTimeout(() => {
            this._maximizeRetryTimeout = 0;
            try {
                if (!this._isWindowMaximized(win)) {
                    if (!win.has_focus?.()) {
                        win.activate(Meta.CURRENT_TIME);
                    }
                    this._sendKeyPress([
                        Clutter.KEY_Super_L,
                        Clutter.KEY_Up
                    ]);
                }
            }
            catch (e) {
                console.error('Window Gestures: maximize fallback failed', e);
            }
        }, 120);
        return true;
    }

    // Get padding edge size
    _edgeSize() {
        return this._settings.get_int('edge-size');
    }

    // Get top padding edge size
    _topEdgeSize() {
        return this._settings.get_int('top-edge-size');
    }

    // Get gesture threshold
    _gestureThreshold() {
        return this._settings.get_int('gesture-threshold');
    }

    // Get acceleration
    _getAcceleration() {
        return (this._settings.get_int('gesture-acceleration') * 0.1);
    }

    // Get gesture threshold
    _gestureCancelThreshold() {
        return this._settings.get_int('gesture-cancel-threshold');
    }

    // Is 3 Finger
    _gestureNumFinger() {
        return this._settings.get_boolean("three-finger") ? 3 : 4;
    }

    // Functions Settings
    _getUseActiveWindow() {
        return this._settings.get_boolean("use-active-window");
    }
    _getEnableResize() {
        return this._settings.get_boolean("fn-resize");
    }
    _getEnableMove() {
        return this._settings.get_boolean("fn-move");
    }
    _getEnableMaxSnap() {
        return this._settings.get_boolean("fn-maximized-snap");
    }
    _getEnableMoveSnap() {
        return this._settings.get_boolean("fn-move-snap");
    }
    _getEnableFullscreen() {
        return this._settings.get_boolean("fn-fullscreen");
    }
    _getPinchInScale() {
        return this._settings.get_int('pinch-in-scale');
    }
    _getPinchOutScale() {
        return this._settings.get_int('pinch-out-scale');
    }
    _getPinchEnabled() {
        return this._settings.get_boolean("pinch-enable");
    }
    _getTapHoldMove() {
        return this._settings.get_boolean("taphold-move");
    }

    // Is On Overview
    _isOnOverview() {
        return Boolean(Main.overview?.visible ?? Main.overview?._shown);
    }

    // Check edge flags
    _isEdge(edge) {
        return ((this._edgeAction & edge) == edge);
    }

    // Show Preview
    _showPreview(rx, ry, rw, rh) {
        const targetWindow = this._getActionWindow();
        if (!targetWindow) {
            return;
        }
        const monitorId = typeof targetWindow.get_monitor === 'function'
            ? targetWindow.get_monitor()
            : this._monitorId;
        global.window_manager.emit("show-tile-preview",
            targetWindow, new Mtk.Rectangle({
                x: Math.round(rx),
                y: Math.round(ry),
                width: Math.round(rw),
                height: Math.round(rh),
            }), monitorId
        );
    }

    _windowAtPointByGeometry(pointerX, pointerY, margin = 0) {
        const actors = global.get_window_actors?.() || [];

        // Window actors are returned in stacking order. Walk backwards so an
        // overlapping window on top wins over one below it.
        for (let i = actors.length - 1; i >= 0; i--) {
            const actor = actors[i];
            const win = actor?.meta_window || actor?.get_meta_window?.();
            if (!win || this._isWindowBlacklist(win)) {
                continue;
            }
            if (typeof win.showing_on_its_workspace === 'function' &&
                !win.showing_on_its_workspace()) {
                continue;
            }

            const rect = win.get_frame_rect?.();
            if (!rect) {
                continue;
            }
            const right = rect.x + rect.width;
            const bottom = rect.y + rect.height;
            if (pointerX >= rect.x - margin && pointerX <= right + margin &&
                pointerY >= rect.y - margin && pointerY <= bottom + margin) {
                return win;
            }
        }
        return null;
    }

    // Find Target Window
    _findPointerWindow() {
        let [pointerX, pointerY] = global.get_pointer();
        let target = null;
        const currActor = global.stage.get_actor_at_pos(
            Clutter.PickMode.REACTIVE, pointerX, pointerY
        );

        if (currActor) {
            // First try the actor tree. This is fast when the picked actor is
            // part of the window actor, but Shell UI actors can sit above it.
            let currWindow = currActor;
            const visited = new Set();
            while (currWindow && !currWindow.get_meta_window) {
                if (visited.has(currWindow)) {
                    currWindow = null;
                    break;
                }
                visited.add(currWindow);
                currWindow = currWindow.get_parent?.() || null;
            }
            target = currWindow?.get_meta_window?.() || null;
        }

        // GNOME 50 can return a reactive child or Shell overlay which has no
        // Meta.Window parent. Fall back to window frame geometry, then allow a
        // small outside margin so grabbing a one-pixel border still resizes.
        target ||= this._windowAtPointByGeometry(pointerX, pointerY, 0);
        target ||= this._windowAtPointByGeometry(
            pointerX, pointerY, Math.max(4, this._edgeSize())
        );
        return target;
    }

    _resizeActionAtPoint(win, pointerX, pointerY, edge) {
        const rect = win?.get_frame_rect?.();
        if (!rect) {
            return WindowEdgeAction.NONE;
        }

        const left = rect.x;
        const top = rect.y;
        const right = left + rect.width;
        const bottom = top + rect.height;
        const withinX = pointerX >= left - edge && pointerX <= right + edge;
        const withinY = pointerY >= top - edge && pointerY <= bottom + edge;
        if (!withinX || !withinY) {
            return WindowEdgeAction.NONE;
        }

        const nearLeft = Math.abs(pointerX - left) <= edge;
        const nearRight = Math.abs(pointerX - right) <= edge;
        const nearTop = Math.abs(pointerY - top) <= edge;
        const nearBottom = Math.abs(pointerY - bottom) <= edge;
        let action = WindowEdgeAction.NONE;

        if (nearLeft) {
            action |= WindowEdgeAction.RESIZE_LEFT;
        }
        else if (nearRight) {
            action |= WindowEdgeAction.RESIZE_RIGHT;
        }
        if (nearBottom) {
            action |= WindowEdgeAction.RESIZE_BOTTOM;
        }
        // Keep the middle of the title bar for moving. The upper corners can
        // still resize diagonally, matching the original behaviour.
        else if (nearTop && (nearLeft || nearRight)) {
            action |= WindowEdgeAction.RESIZE_TOP;
        }

        return action === WindowEdgeAction.NONE
            ? WindowEdgeAction.NONE
            : action | WindowEdgeAction.RESIZE;
    }

    // Get Alt Tabs List
    _getWindowTabList() {
        let wm = global.workspace_manager;
        let workspace = wm.get_active_workspace();
        let windows = global.display.get_tab_list(
            Meta.TabList.NORMAL_ALL, workspace
        );
        return windows.map(w => {
            return w.is_attached_dialog() ? w.get_transient_for() : w;
        }).filter(Boolean).filter((w, i, a) => {
            const skipTaskbar = typeof w.is_skip_taskbar === 'function'
                ? w.is_skip_taskbar()
                : Boolean(w.skip_taskbar);
            return !skipTaskbar && a.indexOf(w) === i;
        });
    }

    // Hide Preview
    _hidePreview() {
        global.window_manager?.emit?.("hide-tile-preview");
    }

    // Simulate keypress (up -> down)
    _sendKeyPress(combination) {
        if (!this._virtualKeyboard || !Array.isArray(combination)) {
            return;
        }
        const timeUs = this._eventTimeUs();
        combination.forEach(key => this._virtualKeyboard.notify_keyval(
            timeUs, key, Clutter.KeyState.PRESSED)
        );
        [...combination].reverse().forEach(key =>
            this._virtualKeyboard.notify_keyval(
                timeUs + 1, key, Clutter.KeyState.RELEASED
            ));
    }

    // Move Mouse Pointer
    _movePointer(x, y) {
        if (!this._isActiveWin && this._virtualTouchpad) {
            // Move only if not use active window. Virtual devices expect a
            // monotonic timestamp in microseconds.
            this._virtualTouchpad.notify_relative_motion(
                this._eventTimeUs(), x, y
            );
        }
    }

    // window management
    _winmanWinApp(win) {
        return Shell.WindowTracker.get_default()
            .get_window_app(win);
        // App.create_icon_texture;
    }

    // Snap Window
    _setSnapWindow(snapRight) {
        const targetWindow = this._getActionWindow();
        if (!targetWindow) {
            return;
        }
        if (!targetWindow.has_focus()) {
            targetWindow.activate(Meta.CURRENT_TIME);
        }
        // TODO: Use a non-keyboard API for snap left/right when Mutter exposes one.
        if (snapRight) {
            this._sendKeyPress([Clutter.KEY_Super_L, Clutter.KEY_Right]);
        }
        else {
            this._sendKeyPress([Clutter.KEY_Super_L, Clutter.KEY_Left]);
        }
    }

    // Move to Workspace
    _moveWindowWorkspace(moveRight) {
        if ((this._targetWindow == null) ||
            !Meta.prefs_get_dynamic_workspaces()) {
            return;
        }
        let wsid = this._targetWindow.get_workspace().index();
        if (wsid == 0 && !moveRight) {
            this._insertWorkspace(0, this._targetWindow);
            return;
        }
        let tw = this._targetWindow.get_workspace()
            .get_neighbor(moveRight ? Meta.MotionDirection.RIGHT :
                Meta.MotionDirection.LEFT);
        this._targetWindow.change_workspace(tw);
        this._targetWindow.activate(Meta.CURRENT_TIME);
    }

    // Insert new workspace
    _insertWorkspace(pos, chkwin) {
        // Main.wm.insertWorkspace(0);
        let wm = global.workspace_manager;
        if (!Meta.prefs_get_dynamic_workspaces()) {
            return -1;
        }
        wm.append_new_workspace(false, Meta.CURRENT_TIME);
        let windows = global.get_window_actors().map(a => a.meta_window);
        windows.forEach(window => {
            if (chkwin && chkwin == window)
                return -1;
            if (window.get_transient_for() != null)
                return -1;
            if (window.is_override_redirect())
                return -1;
            const onAllWorkspaces = typeof window.is_on_all_workspaces === 'function'
                ? window.is_on_all_workspaces()
                : Boolean(window.on_all_workspaces);
            if (onAllWorkspaces)
                return -1;
            let index = window.get_workspace().index();
            if (index < pos)
                return -1;
            window.change_workspace_by_index(index + 1, true);
        });
        if (chkwin) {
            wm.get_workspace_by_index(pos + 1).activate(
                Meta.CURRENT_TIME
            );
            chkwin.change_workspace_by_index(pos, true);
            this._targetWindow.activate(Meta.CURRENT_TIME);
        }
        return pos;
    }
    _isDynamicWorkspace() {
        return Meta.prefs_get_dynamic_workspaces();
    }

    // Have Left Workspace
    _workspaceHavePrev() {
        if (this._targetWindow == null) {
            return false;
        }
        return (this._targetWindow.get_workspace().index() > 0);
    }

    _resetWinPos() {
        if (this._targetWindow == null) {
            return;
        }

        // Reset
        this._targetWindow.move_frame(
            true,
            this._startWinArea.x,
            this._startWinArea.y
        );
    }

    // Activate Target Window
    _activateWindow() {
        if (this._targetWindow == null) {
            return;
        }

        // Activate window if not focused yet
        if (!this._targetWindow.has_focus()) {
            this._targetWindow.activate(
                Meta.CURRENT_TIME
            );
        }
    }

    // Swipe window move handler
    _swipeUpdateMove() {
        this._activateWindow();

        // gnome-shell-extension-tiling-assistant support
        if (this._isTiled(this._targetWindow)) {
            const r = this._getUntiledRect(this._targetWindow);
            if (r) {
                this._startWinArea.x = r.x;
                this._startWinArea.y = r.y;
                this._startWinArea.width = r.width;
                this._startWinArea.height = r.height;
                this._sendKeyPress([Clutter.KEY_Super_L, Clutter.KEY_Down]);
            }
        }

        const allowSideSnap = this._getEnableMoveSnap();
        const allowTopSnap = this._getEnableMaxSnap();
        const mX = this._monitorArea.x;
        const mY = this._monitorArea.y;
        const mW = this._monitorArea.width;
        const mR = mX + mW;
        const current = this._targetWindow.get_frame_rect?.() ||
            this._startWinArea;
        const stepX = this._movePos.x - this._appliedMovePos.x;
        const stepY = this._movePos.y - this._appliedMovePos.y;
        this._appliedMovePos.x = this._movePos.x;
        this._appliedMovePos.y = this._movePos.y;

        // The touchpad gesture does not move the real pointer, so use a
        // virtual drag point derived from the starting pointer and gesture
        // delta for our own snap preview.
        const dragX = this._startPos.x + this._movePos.x;
        const dragY = this._startPos.y + this._movePos.y;
        const snapDistance = Math.max(16, Math.min(this._edgeSize(), 48));

        // user_op=false is important here: Mutter's normal interactive move
        // path applies edge resistance/tiling. The extension draws and commits
        // its own snap preview, so applying those constraints a second time
        // makes the window appear to freeze as soon as it touches an edge.
        this._targetWindow.move_frame(
            false, current.x + stepX, current.y + stepY);

        if (allowSideSnap && dragX <= mX + snapDistance) {
            this._showPreview(
                mX, mY, this._monitorArea.width / 2,
                this._monitorArea.height
            );
            this._edgeAction = WindowEdgeAction.MOVE |
                WindowEdgeAction.MOVE_SNAP_LEFT;
        }
        else if (allowSideSnap && dragX >= mR - snapDistance) {
            this._showPreview(
                mX + (this._monitorArea.width / 2), mY,
                this._monitorArea.width / 2, this._monitorArea.height
            );
            this._edgeAction = WindowEdgeAction.MOVE |
                WindowEdgeAction.MOVE_SNAP_RIGHT;
        }
        else if (allowTopSnap && dragY <= mY + snapDistance) {
            this._showPreview(
                mX, mY, this._monitorArea.width,
                this._monitorArea.height
            );
            this._edgeAction = WindowEdgeAction.MOVE |
                WindowEdgeAction.MOVE_SNAP_TOP;
        }
        else {
            this._edgeAction = WindowEdgeAction.MOVE;
            this._hidePreview();
        }
        return Clutter.EVENT_STOP;
    }

    // Swipe window resize handler
    _swipeUpdateResize(dx, dy) {
        this._activateWindow();
        // Move cursor pointer
        this._movePointer(
            (this._isEdge(WindowEdgeAction.RESIZE_LEFT) ||
                this._isEdge(WindowEdgeAction.RESIZE_RIGHT)) ? dx : 0,
            (this._isEdge(WindowEdgeAction.RESIZE_TOP) ||
                this._isEdge(WindowEdgeAction.RESIZE_BOTTOM)) ? dy : 0
        );
        // Resize actions
        let tX = this._startWinArea.x;
        let tY = this._startWinArea.y;
        let tW = this._startWinArea.width;
        let tH = this._startWinArea.height;
        if (this._isEdge(WindowEdgeAction.RESIZE_BOTTOM)) {
            tH += this._movePos.y;
        }
        else if (this._isEdge(WindowEdgeAction.RESIZE_TOP)) {
            tY += this._movePos.y;
            tH -= this._movePos.y;
        }
        if (this._isEdge(WindowEdgeAction.RESIZE_RIGHT)) {
            tW += this._movePos.x;
        }
        else if (this._isEdge(WindowEdgeAction.RESIZE_LEFT)) {
            tX += this._movePos.x;
            tW -= this._movePos.x;
        }
        let tR = tX + tW;
        let tB = tY + tH;
        let mX = this._monitorArea.x;
        let mY = this._monitorArea.y;
        let mW = this._monitorArea.width;
        let mH = this._monitorArea.height;
        let mR = mX + mW;
        let mB = mY + mH;
        // edge
        if (tX < mX) {
            tX = mX;
            tW = tR - tX;
        }
        if (tY < mY) {
            tY = mY;
            tH = tB - tY;
        }
        if (tR > mR) {
            tW = mR - tX;
        }
        if (tB > mB) {
            tH = mB - tY;
        }
        // Resize Window
        this._targetWindow.move_resize_frame(
            false,
            Math.round(tX), Math.round(tY),
            Math.max(1, Math.round(tW)), Math.max(1, Math.round(tH))
        );
        return Clutter.EVENT_STOP;
    }

    // Begin swipe gesture
    _swipeBegin(numfingers) {
        // Swipe Variables
        this._swipeIsWin = (numfingers == this._gestureNumFinger());

        // Keep the original dual-mode three-finger behaviour: a normal
        // horizontal swipe stays with GNOME's workspace gesture, while a
        // three-finger hold followed by a swipe is claimed later for the
        // configured previous/next-window action.
        if (this._isOnOverview() && !this._swipeIsWin) {
            return Clutter.EVENT_PROPAGATE;
        }

        // Init gesture variables
        this._gesture.begin = true;
        this._gesture.fingers = numfingers;
        this._gesture.progress = 0;

        // Action Variables
        this._gesture.action = 0;
        this._gesture.action_cmp = 0;
        this._gesture.action_id = 0;

        // Velocity Variables
        this._gesture.velocity = this._velocityInit();
        this._velocityAppend(this._gesture.velocity, 0);

        // Get current mouse position
        let [pointerX, pointerY, pointerZ] = global.get_pointer();
        this._startPos.x = pointerX;
        this._startPos.y = pointerY;
        this._movePos.x = this._movePos.y = 0;

        // Configs
        let allowResize = this._getEnableResize();
        let allowMove = this._getEnableMove();
        const useActiveWindow = this._getUseActiveWindow();
        const tapHoldMove = this._getTapHoldMove();
        this._isActiveWin = false;
        this._targetWindow = null;

        // Clear unswipe tap-hold
        if ((this._tapHoldTick != 1) &&
            (this._tapHoldTick < this._tick())) {
            this._tapHold = this._tapHoldTick = 0;
            this._tapHoldWin = null;
        }

        if (this._tapHoldWin) {
            this._targetWindow = this._tapHoldWin;
            this._tapHoldWin = null;
        }
        else if (!useActiveWindow && !tapHoldMove) {
            this._targetWindow = this._findPointerWindow();
        }
        if (!this._targetWindow) {
            // Fall back to the focused window. Resize is still allowed when
            // the pointer begins near one of that window's resize edges.
            this._targetWindow = global.display.get_focus_window();
            if (!this._targetWindow) {
                return this._swipeIsWin ?
                    Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
            }
            this._isActiveWin = true;
        }

        // Set opener window as target if it was dialog
        if (this._targetWindow.is_attached_dialog()) {
            this._targetWindow = this._targetWindow.get_transient_for();
        }

        // Check blacklist window
        if (this._isWindowBlacklist(this._targetWindow)) {
            this._targetWindow = null;
            return this._swipeIsWin ?
                Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
        }

        // Get monitor area
        this._monitorArea = this._targetWindow.get_work_area_current_monitor();

        // Get monitor id
        this._monitorId = global.display.get_monitor_index_for_rect(
            this._monitorArea
        );

        // Get start frame rectangle
        this._startWinArea = this._targetWindow.get_frame_rect();

        // Window area as local value
        let wLeft = this._startWinArea.x;
        let wTop = this._startWinArea.y;
        let wRight = wLeft + this._startWinArea.width;

        // Detect window edge
        let edge = this._edgeSize();
        let topEdge = this._topEdgeSize();

        // Default edge: need move event for more actions
        this._edgeAction = WindowEdgeAction.NONE;
        this._edgeGestured = 0;

        // Check allow resize. Do not depend on actor lookup success: the
        // geometry fallback or focused-window fallback may still be correct.
        if (this._swipeIsWin && allowResize &&
            this._targetWindow.allows_resize() &&
            !this._isTiled(this._targetWindow) &&
            !this._isWindowMaximized(this._targetWindow)) {
            this._edgeAction = this._resizeActionAtPoint(
                this._targetWindow,
                this._startPos.x,
                this._startPos.y,
                edge
            );
        }
        if (this._swipeIsWin && !this._isEdge(WindowEdgeAction.RESIZE)) {
            let setmove = false;
            if (tapHoldMove) {
                if (this._tapHold == this._gestureNumFinger()) {
                    // Tap and hold
                    setmove = true;
                }
            }
            else if (allowMove &&
                this._startPos.x <= wRight &&
                this._startPos.x >= wLeft &&
                this._startPos.y >= wTop &&
                this._startPos.y <= wTop + topEdge) {
                // Mouse in top side of window
                setmove = true;
            }
            if (setmove) {
                if (this._targetWindow.allows_move() &&
                    !this._isWindowMaximized(this._targetWindow)) {
                    // Delay choosing MOVE until the first clear direction.
                    // Upward remains available for the configured four-finger
                    // action (normally maximize); down/horizontal starts move.
                    this._moveCandidate = true;
                }
            }
        } else if (this._tapHold > 2 &&
            this._tapHold != this._gestureNumFinger()) {
            this._edgeAction = WindowEdgeAction.GESTURE_DOWN;
            this._movePos.y = (this._gestureThreshold() / 4) + 1;
        }

        return this._swipeIsWin ?
            Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    }

    _swipeUpdate(dx, dy) {
        if (!this._gesture.begin) {
            return Clutter.EVENT_PROPAGATE;
        }

        // Moving coordinate
        this._movePos.x += dx;
        this._movePos.y += dy;

        // Move & Resize Handler
        if (this._isEdge(WindowEdgeAction.MOVE)) {
            return this._swipeUpdateMove();
        }
        else if (this._isEdge(WindowEdgeAction.RESIZE)) {
            return this._swipeUpdateResize(dx, dy);
        }

        // Get threshold setting
        let threshold = this._gestureThreshold();
        let combineTrigger = this._gestureThreshold() * 2;
        let trigger = (threshold / 4) + 1;
        let target = 1.00 * (trigger + (threshold * 10));
        let absX = Math.abs(this._movePos.x);
        let absY = Math.abs(this._movePos.y);

        if (this._moveCandidate &&
            this._edgeAction == WindowEdgeAction.NONE &&
            (absX >= trigger || absY >= trigger)) {
            const isClearUp = this._movePos.y <= -trigger && absY >= absX;
            this._moveCandidate = false;
            if (!isClearUp && this._targetWindow?.allows_move?.()) {
                this._edgeAction = WindowEdgeAction.MOVE;
                return this._swipeUpdateMove();
            }
        }

        // Find gesture directions
        if (this._edgeAction == WindowEdgeAction.NONE) {
            if (absX >= trigger || absY >= trigger) {
                if (absX > absY) {
                    if (this._movePos.x <= 0 - trigger) {
                        this._edgeAction = WindowEdgeAction.GESTURE_LEFT;
                    }
                    else if (this._movePos.x >= trigger) {
                        this._edgeAction = WindowEdgeAction.GESTURE_RIGHT;
                    }
                    this._movePos.y = 0;
                }
                else {
                    if (this._movePos.y <= 0 - trigger) {
                        this._edgeAction = WindowEdgeAction.GESTURE_UP;
                    }
                    else if (this._movePos.y >= trigger) {
                        this._edgeAction = WindowEdgeAction.GESTURE_DOWN;
                        if (this._swipeIsWin) {
                            let allowMove = this._getEnableMove();
                            let holdMove = this._getTapHoldMove();

                            if (!allowMove || holdMove) {
                                if (!this._isWindowMaximized(this._targetWindow) &&
                                    !this._isTiled(this._targetWindow)) {
                                    this._edgeGestured = 1;
                                }
                                else {
                                    this._edgeGestured = 0;
                                }
                            }
                            else if (
                                !this._edgeGestured &&
                                !this._targetWindow.is_fullscreen() &&
                                !this._isWindowMaximized(this._targetWindow) &&
                                this._targetWindow.allows_move()) {
                                this._edgeAction = WindowEdgeAction.MOVE;
                                return this._swipeUpdateMove();
                            }
                        }
                    }
                    this._movePos.x = 0;
                }
                this._edgeGestured = this._edgeGestured ? 2 : 1;
                this._gesture.velocity = this._velocityInit();
                this._velocityAppend(this._gesture.velocity, 0);
            }
        }

        let prog = 0;
        let vert = 0;
        let horiz = 0;
        if (this._isEdge(WindowEdgeAction.GESTURE_LEFT)) {
            // Keep the original behaviour for the non-window finger count:
            // a plain horizontal swipe belongs to GNOME's workspace gesture.
            // It is claimed by this extension only after a hold has set
            // GESTURE_DOWN and _hooked.
            if (!this._swipeIsWin && !this._hooked) {
                return Clutter.EVENT_PROPAGATE;
            }
            let xmove = this._movePos.x + trigger;
            if (this._isEdge(WindowEdgeAction.GESTURE_UP) ||
                this._isEdge(WindowEdgeAction.GESTURE_DOWN)) {
                xmove = this._movePos.x + combineTrigger;
            }
            else if (!this._swipeIsWin) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (xmove < 0) {
                prog = Math.abs(xmove) / target;
            }
            horiz = 1;
        }
        else if (this._isEdge(WindowEdgeAction.GESTURE_RIGHT)) {
            if (!this._swipeIsWin && !this._hooked) {
                return Clutter.EVENT_PROPAGATE;
            }
            let xmove = this._movePos.x - trigger;
            if (this._isEdge(WindowEdgeAction.GESTURE_UP) ||
                this._isEdge(WindowEdgeAction.GESTURE_DOWN)) {
                xmove = this._movePos.x - combineTrigger;
            }
            else if (!this._swipeIsWin) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (xmove > 0) {
                prog = xmove / target;
            }
            horiz = 2;
        }
        else if (this._isEdge(WindowEdgeAction.GESTURE_UP)) {
            if (!this._swipeIsWin && !this._hooked) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (this._movePos.y < 0) {
                prog = Math.abs(this._movePos.y) / target;
            }
            vert = 1;
        }
        else if (this._isEdge(WindowEdgeAction.GESTURE_DOWN)) {
            if (!this._swipeIsWin && this._isOnOverview()) {
                return Clutter.EVENT_PROPAGATE;
            }
            if (!this._swipeIsWin) {
                this._hooked = true;
            }
            if (this._movePos.y > 0) {
                let movey = this._movePos.y - (this._swipeIsWin ?
                    threshold : (threshold * 6));
                if (movey < 0) {
                    movey = 0;
                }
                prog = movey / target;
            }
            vert = 2;
        }

        if (vert) {
            if (absX >= trigger && ((vert == 1 && this._swipeIsWin) ||
                (vert == 2 && !this._swipeIsWin))) {
                if (vert == 1 || prog == 0) {
                    // Combination gesture (Down + Left/Right)
                    if (this._movePos.x <= 0 - combineTrigger) {
                        this._edgeAction |= WindowEdgeAction.GESTURE_LEFT;
                        this._gesture.velocity = this._velocityInit();
                        this._velocityAppend(this._gesture.velocity, 0);
                        this._movePos.x = 0 - combineTrigger;
                        return this._swipeUpdate(0, 0);
                    }
                    else if (this._movePos.x >= combineTrigger) {
                        this._edgeAction |= WindowEdgeAction.GESTURE_RIGHT;
                        this._gesture.velocity = this._velocityInit();
                        this._velocityAppend(this._gesture.velocity, 0);
                        this._movePos.x = combineTrigger;
                        return this._swipeUpdate(0, 0);
                    }
                }
            }
        }
        else if (horiz) {
            if (this._isEdge(WindowEdgeAction.GESTURE_UP)) {
                vert = 1;
                // Reset to single gesture
                if (Math.abs(this._movePos.x) < combineTrigger) {
                    this._edgeAction = WindowEdgeAction.GESTURE_UP;
                    this._gesture.velocity = this._velocityInit();
                    this._velocityAppend(this._gesture.velocity, 0);
                    this._movePos.y = 0 - combineTrigger;
                    return this._swipeUpdate(0, 0);
                }
            }
            else if (this._isEdge(WindowEdgeAction.GESTURE_DOWN)) {
                vert = 2;
                // Reset to single gesture
                if (Math.abs(this._movePos.x) < combineTrigger) {
                    this._edgeAction = WindowEdgeAction.GESTURE_DOWN;
                    this._gesture.velocity = this._velocityInit();
                    this._velocityAppend(this._gesture.velocity, 0);
                    this._movePos.y = combineTrigger;
                    return this._swipeUpdate(0, 0);
                }
            }
        }

        // Switch/cancel when the gesture reverses close to its origin.
        const cancelThreshold = this._gestureCancelThreshold();
        if (
            (vert == 1 && this._movePos.y > -cancelThreshold) ||
            (vert == 2 && this._movePos.y < cancelThreshold) ||
            (horiz == 1 && this._movePos.x > -cancelThreshold) ||
            (horiz == 2 && this._movePos.x < cancelThreshold)
        ) {
            if (!(this._isEdge(WindowEdgeAction.GESTURE_DOWN) && horiz)) {
                if (vert) {
                    this._movePos.x = 0;
                }
                if (horiz) {
                    this._movePos.y = 0;
                }
                this._edgeAction = WindowEdgeAction.NONE;
                this._gesture.velocity = this._velocityInit();
                this._velocityAppend(this._gesture.velocity, 0);
                return this._swipeUpdate(0, 0);
            }
        }

        // Limit progress
        let oprog = prog;
        if (prog >= 1) {
            prog = 1.0;
        }
        this._gesture.action = 0;

        // Set action
        if (vert == 0) {
            // Plain horizontal gestures use the window-finger action only.
            // With the other finger count they have already propagated to
            // GNOME. A hold-then-horizontal gesture carries GESTURE_DOWN and
            // is mapped below to swipe3-left/right (5/6), as in the original.
            this._gesture.action = horiz;
        }
        else {
            if (!this._swipeIsWin) {
                if (horiz && vert == 2) {
                    // down + horiz
                    this._gesture.action = horiz + 4; // left=5, right=6
                }
                else {
                    // vert
                    this._gesture.action = (vert == 2) ? 4 : 7; // d=4, u=7
                }
            }
            else {
                if (horiz && vert == 1) {
                    // up + horiz
                    this._gesture.action = horiz + 50; // left=51, right=52
                }
                else {
                    // vert
                    this._gesture.action = (vert == 2) ?
                        ((this._edgeGestured == 1) ? 53 : 3) :
                        12; // up=12, dn=53, up+dn=3
                }
            }
        }

        // Cancel action
        if (this._gesture.action_cmp &&
            (this._gesture.action != this._gesture.action_cmp)) {
            // Send Cancel State
            let aid = this._actionIdGet(this._gesture.action_cmp);
            if (aid) {
                this._runAction(aid, 1, 0);
            }
        }

        // Update progress & velocity
        this._gesture.progress = prog;
        this._velocityAppend(this._gesture.velocity,
            this._gesture.progress);

        if (this._gesture.action) {
            let aid = this._actionIdGet(this._gesture.action);
            if (aid) {
                if (aid === 24 || aid >= 50) {
                    this._activateWindow();
                }

                if (oprog >= 1.0 && (aid >= 4 && aid <= 7)) {
                    let cache = this._actionWidgets && this._actionWidgets.cacheWinTabList;
                    let isPrv = (aid == 5 || aid == 7);
                    let hitBoundary = false;
                    if (cache && cache.wins) {
                        if (isPrv && cache.sel <= 0) hitBoundary = true;
                        if (!isPrv && cache.sel >= cache.wins.length - 1) hitBoundary = true;
                    }

                    if (!hitBoundary) {
                        // Continuous infinite scroll wrap
                        this._runAction(aid, 2, 1.0);

                        if (this._movePos.x < 0) {
                            this._movePos.x += target;
                        } else if (this._movePos.x > 0) {
                            this._movePos.x -= target;
                        }

                        if (this._movePos.y < 0) {
                            this._movePos.y += target;
                        } else if (this._movePos.y > 0) {
                            this._movePos.y -= target;
                        }

                        let newProg = oprog - 1.0;
                        if (newProg < 0) newProg = 0;
                        if (newProg >= 1.0) newProg = 0.99;

                        this._gesture.progress = newProg;
                        this._runAction(aid, 0, newProg, 0);
                        this._gesture.action_cmp = this._gesture.action;
                        return Clutter.EVENT_STOP;
                    }
                }

                this._runAction(aid, 0, this._gesture.progress, oprog);
            }
            this._gesture.action_cmp = this._gesture.action;
        }

        return Clutter.EVENT_STOP;
    }

    _swipeEnd(cancelled = false) {
        // Check move snap
        if (this._isEdge(WindowEdgeAction.MOVE)) {
            this._hidePreview();
            if (cancelled) {
                this._resetWinPos();
            }
            else if (this._isEdge(WindowEdgeAction.MOVE_SNAP_TOP)) {
                this._scheduleMaximize(this._targetWindow);
            }
            else if (this._isEdge(WindowEdgeAction.MOVE_SNAP_LEFT)) {
                this._setSnapWindow(0);
            }
            else if (this._isEdge(WindowEdgeAction.MOVE_SNAP_RIGHT)) {
                this._setSnapWindow(1);
            }
            this._hooked = false;
            this._clearVars();
            return Clutter.EVENT_STOP;
        }

        // Gesture Release. Unclaimed three-finger gestures must keep
        // propagating through END so GNOME can finish its workspace animation.
        let retval = (!this._swipeIsWin && !this._hooked) ?
            Clutter.EVENT_PROPAGATE : Clutter.EVENT_STOP;
        this._hooked = false;
        if (this._gesture.action) {
            let aid = this._actionIdGet(this._gesture.action);
            if (aid) {
                if (cancelled) {
                    this._runAction(aid, 1, 0);
                    this._clearVars();
                    return retval;
                }
                const isWindowStateAction = aid === 24 ||
                    (aid >= 50 && aid <= 53);
                let issnapaction = (aid == 51 || aid == 52);
                if ((this._gesture.progress < 1.0) && !issnapaction &&
                    !isWindowStateAction) {
                    // Fling Velocity
                    let vel = this._velocityCalc(this._gesture.velocity);
                    if (vel > 0.001) {
                        const actionWindow = this._getActionWindow();
                        let me = this;
                        this._velocityFling(vel,
                            this._gesture.progress,
                            1.0, 30,
                            function (state, prog) {
                                me._runAction(aid, state, prog,
                                    undefined, actionWindow);
                            }
                        );
                        this._clearVars();
                        return retval;
                    }
                }
                this._runAction(aid, 1, this._gesture.progress);
            }
        }
        this._clearVars();
        return retval;
    }

    // Swipe Handler
    _swipeEventHandler(actor, event) {
        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.END) {
            return this._gesture.begin
                ? this._swipeEnd(false)
                : Clutter.EVENT_PROPAGATE;
        }
        if (phase === Clutter.TouchpadGesturePhase.CANCEL) {
            // The original extension treated END and CANCEL the same. On the
            // affected GNOME 50 touchpad stack, a recognized four-finger up
            // gesture can finish with CANCEL, so cancelling it here prevents
            // the configured maximize action from ever being committed.
            // Preserve cancellation for every other gesture, but finish a
            // pure four-finger-up action normally when it maps to action 24.
            const finishMaximize = this._gesture.action === 12 &&
                this._actionIdGet(12) === 24;
            if (finishMaximize) {
                console.log(
                    `Window Gestures V12: committing maximize from CANCEL, ` +
                    `progress=${this._gesture.progress.toFixed(3)}`
                );
            }
            return this._gesture.begin
                ? this._swipeEnd(!finishMaximize)
                : Clutter.EVENT_PROPAGATE;
        }

        const numfingers = event.get_touchpad_gesture_finger_count();
        if (numfingers != 3 && numfingers != 4) {
            return Clutter.EVENT_PROPAGATE;
        }

        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            return this._swipeBegin(numfingers);
        }
        if (phase === Clutter.TouchpadGesturePhase.UPDATE) {
            const [dx, dy] = event.get_gesture_motion_delta();
            return this._swipeUpdate(
                dx * this._getAcceleration(),
                dy * this._getAcceleration()
            );
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Get Current Action Id
    _pinchGetCurrentActionId() {
        if (this._gesture.begin && this._gesture.action != 0) {
            if (this._gesture.action != this._gesture.action_cmp) {
                this._gesture.action_id = this._actionIdGet(
                    (this._gesture.fingers == 3) ?
                        this._gesture.action + 7 :
                        this._gesture.action + 9
                );
                this._gesture.action_cmp = this._gesture.action;
            }
            return this._gesture.action_id;
        }
        return 0;
    }

    // Update Pinch
    _pinchUpdate(pinch_scale) {
        if (this._gesture.begin) {
            let pIn = (this._getPinchInScale() / 100.0);
            let pOut = (this._getPinchOutScale() / 100.0);

            // Get prediction action & current progress position
            if (pinch_scale < 1.0) {
                if (pinch_scale < pIn) {
                    pinch_scale = pIn;
                }
                this._gesture.action = 1;
                this._gesture.progress = (1.0 - pinch_scale) / (1.0 - pIn);
            }
            else if (pinch_scale > 1.0) {
                if (pinch_scale > pOut) {
                    pinch_scale = pOut;
                }
                this._gesture.action = 2;
                this._gesture.progress = (pinch_scale - 1.0) / (pOut - 1.0);
            }
            else {
                this._gesture.action = 0;
                this._gesture.progress = 0;
            }

            if (this._gesture.action_cmp &&
                (this._gesture.action != this._gesture.action_cmp)) {
                // Send Cancel State
                let aid = this._actionIdGet(
                    (this._gesture.fingers == 3) ?
                        this._gesture.action_cmp + 7 :
                        this._gesture.action_cmp + 9
                );
                if (aid) {
                    this._runAction(aid, 1, 0);
                }

                // Reset velocity
                this._gesture.velocity = this._velocityInit();
                this._velocityAppend(this._gesture.velocity, 0);
            }
            this._velocityAppend(this._gesture.velocity,
                this._gesture.progress);

            let action_id = this._pinchGetCurrentActionId();
            if (action_id) {
                this._runAction(action_id, 0,
                    this._gesture.progress
                );
            }
        }
        return Clutter.EVENT_STOP;
    }

    // Pinch Begin
    _pinchBegin(numfingers) {
        // Pinch Variables
        this._gesture.begin = true;
        this._gesture.fingers = numfingers;
        this._gesture.progress = 0;

        // Keep a stable target for the whole gesture. This matters when a
        // pinch action is configured to minimize, close, maximize or restore.
        this._targetWindow = null;
        this._isActiveWin = false;
        if (!this._getUseActiveWindow()) {
            this._targetWindow = this._findPointerWindow();
        }
        if (!this._targetWindow) {
            this._targetWindow = global.display.get_focus_window();
            this._isActiveWin = true;
        }
        if (this._targetWindow?.is_attached_dialog()) {
            this._targetWindow = this._targetWindow.get_transient_for();
        }
        if (this._isWindowBlacklist(this._targetWindow)) {
            this._targetWindow = null;
        }
        if (this._targetWindow) {
            this._monitorArea =
                this._targetWindow.get_work_area_current_monitor();
            this._monitorId = typeof this._targetWindow.get_monitor ===
                'function'
                ? this._targetWindow.get_monitor()
                : global.display.get_monitor_index_for_rect(this._monitorArea);
        }

        // Action Variables
        this._gesture.action = 0;
        this._gesture.action_cmp = 0;
        this._gesture.action_id = 0;

        // Velocity Variables
        this._gesture.velocity = this._velocityInit();
        this._velocityAppend(this._gesture.velocity, 0);
        return Clutter.EVENT_STOP;
    }

    // End Pinch
    _pinchEnd(cancelled = false) {
        let action_id = this._pinchGetCurrentActionId();
        if (action_id) {
            if (cancelled) {
                this._runAction(action_id, 1, 0);
                this._clearVars();
                return Clutter.EVENT_STOP;
            }
            const isWindowStateAction = action_id === 24 ||
                (action_id >= 50 && action_id <= 53);
            if (this._gesture.progress < 1.0 && !isWindowStateAction) {
                // Fling Velocity
                let vel = this._velocityCalc(this._gesture.velocity);
                if (vel > 0.001) {
                    const actionWindow = this._getActionWindow();
                    let me = this;
                    this._velocityFling(vel,
                        this._gesture.progress,
                        1.0, 30,
                        function (state, prog) {
                            me._runAction(action_id, state, prog,
                                undefined, actionWindow);
                        }
                    );
                    this._clearVars();
                    return Clutter.EVENT_STOP;
                }
            }
            this._runAction(action_id, 1, this._gesture.progress);
        }
        this._clearVars();
        return Clutter.EVENT_STOP;
    }

    // Pinch Handler
    _pinchEventHandler(actor, event) {
        if (!this._getPinchEnabled()) {
            return Clutter.EVENT_PROPAGATE;
        }

        const phase = event.get_gesture_phase();
        if (phase === Clutter.TouchpadGesturePhase.END) {
            return this._gesture.begin
                ? this._pinchEnd(false)
                : Clutter.EVENT_PROPAGATE;
        }
        if (phase === Clutter.TouchpadGesturePhase.CANCEL) {
            return this._gesture.begin
                ? this._pinchEnd(true)
                : Clutter.EVENT_PROPAGATE;
        }

        const numfingers = event.get_touchpad_gesture_finger_count();
        if (numfingers != 3 && numfingers != 4) {
            return Clutter.EVENT_PROPAGATE;
        }
        if (phase === Clutter.TouchpadGesturePhase.BEGIN) {
            return this._pinchBegin(numfingers);
        }
        if (phase === Clutter.TouchpadGesturePhase.UPDATE) {
            return this._pinchUpdate(event.get_gesture_pinch_scale());
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _tapHoldGesture(state, numfingers) {
        let isWin = (numfingers == this._gestureNumFinger());
        if (!isWin || this._getTapHoldMove()) {
            if (state) {
                let me = this;
                this._holdTo = setTimeout(() => {
                    me._tapHold = 0;
                    let activeWin = null;
                    if (!me._getUseActiveWindow()) {
                        activeWin = me._findPointerWindow();
                    }
                    if (!activeWin) {
                        activeWin = me._getActionWindow();
                    }
                    if (activeWin && ((activeWin.allows_move() &&
                        !me._isWindowMaximized(activeWin)) || !isWin)) {
                        activeWin.activate(Meta.CURRENT_TIME);
                        me._tapHold = numfingers;
                        me._tapHoldWin = activeWin;
                        me._tapHoldTick = 1;

                        const windowActor = this._trackActor(
                            activeWin.get_compositor_private());
                        if (windowActor) {
                            windowActor.set_pivot_point(0.5, 0.5);
                            windowActor.ease({
                                duration: 100,
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                                scale_y: 1.05,
                                scale_x: 1.05,
                                onStopped: () => {
                                    windowActor.ease({
                                        duration: 100,
                                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                                        scale_y: 1,
                                        scale_x: 1,
                                        onStopped: () => {
                                            windowActor.set_pivot_point(0, 0);
                                            me._untrackActor(windowActor);
                                        }
                                    });
                                }
                            });
                        }
                    }
                }, 100);
            }
            else {
                if (this._holdTo) {
                    clearTimeout(this._holdTo);
                }
                this._tapHoldTick = this._tick() + 100;
                this._holdTo = 0;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
    _tapHoldHandler(actor, event) {
        // Process gestures state
        let numfingers = event.get_touchpad_gesture_finger_count();
        if (numfingers != 3 && numfingers != 4) {
            return Clutter.EVENT_PROPAGATE;
        }
        if (event.get_gesture_phase() == Clutter.TouchpadGesturePhase.BEGIN) {
            return this._tapHoldGesture(1, numfingers);
        }
        return this._tapHoldGesture(0, numfingers);
    }

    // Touch Event Handler
    _touchpadEvent(actor, event) {
        try {
            return this._touchpadEventInternal(actor, event);
        }
        catch (e) {
            const hadActiveGesture = Boolean(
                this._gesture?.begin || this._hooked);
            this._recoverFromRuntimeError('touchpad event failed', e);
            return hadActiveGesture
                ? Clutter.EVENT_STOP
                : Clutter.EVENT_PROPAGATE;
        }
    }

    _touchpadEventInternal(actor, event) {
        if (event.type() == Clutter.EventType.TOUCHPAD_PINCH) {
            return this._pinchEventHandler(actor, event);
        }
        if (event.type() == Clutter.EventType.TOUCHPAD_SWIPE) {
            return this._swipeEventHandler(actor, event);
        }
        if (event.type() == Clutter.EventType.TOUCHPAD_HOLD) {
            return this._tapHoldHandler(actor, event);
        }
        return Clutter.EVENT_PROPAGATE;
    }

    // Get Action Id
    _actionIdGet(type) {
        let cfg_name = "";
        switch (type) {
            case 1: cfg_name = "swipe4-left"; break;
            case 2: cfg_name = "swipe4-right"; break;
            case 3: cfg_name = "swipe4-updown"; break;
            case 4: cfg_name = "swipe3-down"; break;
            case 5: cfg_name = "swipe3-left"; break;
            case 6: cfg_name = "swipe3-right"; break;
            case 7: cfg_name = "swipe3-up"; break;
            case 12: cfg_name = "swipe4-up"; break;
            case 8: cfg_name = "pinch3-in"; break;
            case 9: cfg_name = "pinch3-out"; break;
            case 10: cfg_name = "pinch4-in"; break;
            case 11: cfg_name = "pinch4-out"; break;
            default:
                if (type >= 50 && type <= 53) {
                    // Max & Snap
                    return type;
                }
                return 0;
        }
        return this._settings.get_int(cfg_name);
    }

    // Run Action
    _runAction(id, state, progress, oprog, actionWindow = null) {
        const previousWindow = this._actionWindowOverride;
        if (actionWindow) {
            this._actionWindowOverride = actionWindow;
        }
        try {
            return this._runActionInternal(id, state, progress, oprog);
        }
        catch (e) {
            this._recoverFromRuntimeError(`action ${id} failed`, e);
            return undefined;
        }
        finally {
            this._actionWindowOverride = previousWindow;
        }
    }

    _runActionInternal(id, state, progress, oprog) {
        const _LCASE = 32;
        if (id == 1) {
            //
            // MINIMIZE ACTION
            //
            if (this._isOnOverview()) {
                return; // Ignore on overview
            }

            let activeWin = null;
            let ui = this._actionWidgets.minimize;

            // Init indicator
            if (!ui) {
                activeWin = this._getActionWindow();
                if (this._isWindowBlacklist(activeWin)) {
                    activeWin = null;
                }
                if (activeWin && activeWin.can_minimize()) {
                    ui = this._trackActor(activeWin.get_compositor_private());
                    this._actionWidgets.minimize = ui;
                    if (ui) {
                        ui.set_pivot_point(0.5, 1);
                    }
                }
                else {
                    this._actionWidgets.minimize = ui = -1;
                }
            }

            // Execute Progress
            if (ui && ui != -1) {
                if (!state) {
                    ui.set_pivot_point(0.5, 1);
                    ui.opacity = 255 - Math.round(100 * progress);
                    ui.scale_x = 1.0 - (0.2 * progress);
                    ui.scale_y = 1.0 - (0.2 * progress);
                }
                else {
                    // Action is executed
                    activeWin = null;
                    if (progress >= 1.0) {
                        activeWin = this._getActionWindow();
                        if (activeWin) {
                            if (!activeWin.can_minimize()) {
                                activeWin = null;
                            }
                        }
                    }

                    // Restore
                    ui.ease({
                        duration: Math.round(250 * progress),
                        mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                        opacity: activeWin ? 0 : 255,
                        scale_x: activeWin ? 0 : 1,
                        scale_y: activeWin ? 0 : 1,
                        onStopped: () => {
                            ui.set_pivot_point(0, 0);
                            if (activeWin) {
                                activeWin.minimize();
                                ui.opacity = 0;
                                ui.ease({
                                    duration: 800,
                                    opacity: 0,
                                    onStopped: () => {
                                        ui.opacity = 255;
                                        ui.scale_x = 1;
                                        ui.scale_y = 1;
                                        this._untrackActor(ui);
                                        ui = null;
                                    }
                                });
                            }
                            else {
                                this._untrackActor(ui);
                                ui = null;
                            }
                        }
                    });
                    this._actionWidgets.minimize = null;
                }
            } else if (state) {
                this._actionWidgets.minimize = ui = null;
            }
        }
        else if (id == 2) {
            //
            // CLOSE WINDOW ACTION
            //
            if (this._isOnOverview()) {
                return; // Ignore on overview
            }

            let activeWin = null;
            let ui = this._actionWidgets.close;

            // Init indicator
            if (!ui) {
                activeWin = this._getActionWindow();
                if (this._isWindowBlacklist(activeWin)) {
                    activeWin = null;
                }
                if (activeWin) {
                    ui = this._trackActor(activeWin.get_compositor_private());
                    this._actionWidgets.close = ui;
                    if (ui) {
                        ui.set_pivot_point(0.5, 0.5);
                        this._createShader('close', ui, 'closeindicator');
                        ui._windowGesturesFx?.setValue(0);
                    }
                }
                else {
                    this._actionWidgets.close = ui = -1;
                }
            }

            // Execute Progress
            if (ui && ui != -1) {
                if (!state) {
                    ui.set_pivot_point(0.5, 0.5);
                    ui.opacity = 255 - Math.round(40 * progress);
                    ui.scale_x = 1.0 - (progress * 0.08);
                    ui.scale_y = 1.0 - (progress * 0.08);
                    ui._windowGesturesFx?.setValue(progress * 0.99);
                }
                else {
                    activeWin = null;

                    // Action is executed
                    if (progress >= 1.0) {
                        activeWin = this._getActionWindow();
                    }

                    ui._windowGesturesFx?.release();
                    ui.set_pivot_point(0, 0);
                    ui.opacity = 255;
                    ui.scale_x = 1.0;
                    ui.scale_y = 1.0;
                    this._untrackActor(ui);
                    if (activeWin) {
                        activeWin.delete(
                            Meta.CURRENT_TIME
                        );
                        activeWin = null;
                    }
                    ui = null;
                    this._actionWidgets.close = null;
                }
            } else if (state) {
                this._actionWidgets.close = ui = null;
            }
        }
        else if (id == 3) {
            //
            // SHOW DESKTOP
            //
            if (this._isOnOverview()) { // Ignore on overview
                return;
            }

            let ui = this._actionWidgets.show_desktop;

            // Init indicator
            if (!ui) {
                let monitorArea = global.display.list_all_windows();
                if (monitorArea.length > 0) {
                    ui = [];
                    for (var i = 0; i < monitorArea.length; i++) {
                        if (!this._isWindowBlacklist(monitorArea[i])) {
                            let aui = this._trackActor(monitorArea[i].get_compositor_private());

                            if (aui) {
                                ui.push(aui);
                                let mrect = monitorArea[i]
                                    .get_work_area_current_monitor();
                                let wrect = monitorArea[i].get_frame_rect();

                                // black magic calc ;)
                                let wl = (mrect.width / 32);
                                aui._t_targetx = (mrect.width - wl) - wrect.x;
                                var nx = (0 - (wrect.width - wl)) - wrect.x;
                                aui.set_pivot_point(1.0, 0.5);
                                if (Math.abs(nx) < Math.abs(aui._t_targetx)) {
                                    aui._t_targetx = nx;
                                    aui.set_pivot_point(1, (i % 5) * 0.25);
                                }
                                else {
                                    aui.set_pivot_point(0, (i % 5) * 0.25);
                                }
                            }
                        }
                    }
                    this._actionWidgets.show_desktop = ui;
                }
                else {
                    this._actionWidgets.show_desktop = ui = -1;
                }
            }

            // Execute Progress
            if (ui && ui != -1) {
                if (!state) {
                    ui.forEach((aui) => {
                        aui.opacity = 255 - Math.round(180 * progress);
                        aui.scale_y =
                            aui.scale_x = 1.0 - (progress * 0.6);
                        aui.translation_x = (
                            (progress * progress) * aui._t_targetx
                        );
                    });
                }
                else {
                    // Action is executed
                    if (progress >= 1.0) {
                        // Show Desktop (Super+D)  Clutter.KEY_D
                        this._sendKeyPress(
                            [Clutter.KEY_Super_L,
                            Clutter.KEY_D + _LCASE]
                        );
                    }

                    ui.forEach((aui) => {
                        aui.ease({
                            duration: Math.round(250 * progress),
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            opacity: 255,
                            translation_x: 0,
                            scale_x: 1,
                            scale_y: 1,
                            onStopped: () => {
                                aui.set_pivot_point(0, 0);
                                delete aui._t_targetx;
                                delete aui._t_targety;
                                this._untrackActor(aui);
                            }
                        });
                    });

                    this._actionWidgets.show_desktop = ui = null;
                }
            } else if (state) {
                this._actionWidgets.show_desktop = ui = null;
            }

        }
        else if ((id == 4) || (id == 5)) {
            //
            // NEXT & PREVIOUS WINDOW SWITCHING
            //
            if (this._isOnOverview()) {
                return; // Ignore on overview
            }

            let prv = (id == 5);
            let wid = prv ? "switchwin_prev" : "switchwin_next";
            let ui = this._actionWidgets[wid];

            // Init indicator
            if (!ui) {
                ui = -1;
                let wins = null;
                let listActor = null;

                // Cancel cache win timeout
                if (this._actionWidgets.resetWinlist) {
                    clearTimeout(this._actionWidgets.resetWinlist);
                    this._actionWidgets.resetWinlist = 0;
                }
                // Get cached window list
                if (this._actionWidgets.cacheWinTabList) {
                    wins = this._actionWidgets.cacheWinTabList?.wins;
                    listActor = this._actionWidgets.cacheWinTabList?.actor;
                }
                if (!wins) {
                    // No last cached
                    wins = this._getWindowTabList();
                    if (wins.length > 1) {
                        // Create UI
                        let gsize = Main.layoutManager.uiGroup.get_size();
                        let pad = 8;
                        let posCfg = this._settings.get_int(
                            'winswitch-position'
                        );
                        let lW = (pad * 2) + (wins.length * 144);
                        let lH = (pad * 2) + 128;
                        let lX = (gsize[0] - lW) / 2;
                        let lY = 64; // Top
                        let pivY = 0;
                        if (posCfg == 1) {
                            // Center
                            lY = (gsize[1] - lH) / 2;
                            pivY = 0.5;
                        }
                        else if (posCfg == 2) {
                            // Bottom
                            lY = gsize[1] - (lH + 64);
                            pivY = 1;
                        }
                        listActor = this._createUi(
                            "wgs-winswitch", lX, lY, lW, lH
                        );
                        listActor.set_pivot_point(0.5, pivY);
                        listActor.opacity = 0;
                        listActor.scale_x = 0.5;
                        listActor.scale_y = 0.5;
                        listActor._data = [];
                        for (var i = 0; i < wins.length; i++) {
                            let win = wins[i];
                            let app = this._winmanWinApp(win);
                            let ico = app?.create_icon_texture(128) ||
                                new St.Icon({
                                    icon_name: 'application-x-executable-symbolic',
                                    icon_size: 128,
                                });
                            ico.add_style_class_name("wgs-winswitch-ico");
                            // remove_style_class_name
                            listActor.add_child(ico);
                            ico.set_size(128, 128);
                            ico.set_position((pad * 2) + (144 * i), pad);
                            ico.set_pivot_point(0.5, 0.5);
                            listActor._data.push(
                                {
                                    app: app,
                                    win: win,
                                    ico: ico
                                }
                            )
                        }
                        listActor.viewShow({
                            opacity: 255,
                            scale_x: 1,
                            scale_y: 1
                        }, 200);

                        // Reorder for next (below 1s) calls
                        this._actionWidgets.cacheWinTabList = {
                            sel: 0,
                            first: wins[0],
                            wins: wins,
                            actor: listActor
                        };
                    }
                    else {
                        this._actionWidgets.cacheWinTabList = null;
                    }
                }
                if (wins.length > 1) {
                    let cache = this._actionWidgets.cacheWinTabList;
                    ui = { from: cache.wins[cache.sel] };
                    let nextSel = cache.sel;
                    if (prv) {
                        nextSel--;
                        if (nextSel < 0) nextSel = 0;
                        ui.nsel = -1;
                    }
                    else {
                        nextSel++;
                        if (nextSel >= cache.wins.length) nextSel = cache.wins.length - 1;
                        ui.nsel = 1;
                    }
                    ui.into = cache.wins[nextSel];
                    ui.lstate = 0;
                    ui.from_actor = this._trackActor(ui.from.get_compositor_private());
                    ui.into_actor = this._trackActor(ui.into.get_compositor_private());
                    ui.isBoundary = (ui.from === ui.into);
                    if (!listActor || !ui.from_actor || !ui.into_actor) {
                        ui = -1;
                    }
                    else {
                        ui.from_actor.set_pivot_point(0.5, 1);
                        ui.into_actor.set_pivot_point(0.5, 1);
                    }

                    // Set selected target
                    for (var i = 0; ui != -1 && i < listActor._data.length; i++) {
                        let d = listActor._data[i];
                        if (d.win == ui.from) {
                            d.ico.add_style_class_name("selected");
                            ui.from_ico = d.ico;
                        }
                        else if (d.win == ui.into) {
                            d.ico.remove_style_class_name("selected");
                            ui.into_ico = d.ico;
                        }
                        else {
                            d.ico.remove_style_class_name("selected");
                        }
                    }
                }
                this._actionWidgets[wid] = ui;
            }
            if (ui && ui != -1) {
                if (!state) {
                    if (!ui.isBoundary) {
                        try {
                            ui.from_actor.opacity = 255 - Math.round(80 * progress);
                            ui.from_actor.scale_y =
                                ui.from_actor.scale_x = 1.0 - (0.05 * progress);
                            ui.into_actor.scale_y =
                                ui.into_actor.scale_x = 1.0 + (0.05 * progress);
                        } catch (e) { }
                        if (progress > 0.8) {
                            if (!ui.lstate) {
                                try {
                                    ui.into.raise();
                                } catch (e) { }
                                ui.lstate = 1;
                                ui.from_ico?.remove_style_class_name("selected");
                                ui.into_ico?.add_style_class_name("selected");
                            }
                        }
                        else if (ui.lstate) {
                            try {
                                ui.from.raise();
                            } catch (e) { }
                            ui.lstate = 0;
                            ui.from_ico?.add_style_class_name("selected");
                            ui.into_ico?.remove_style_class_name("selected");
                        }
                    }
                }
                else {
                    if ((progress > 0.8) || ui.lstate) {
                        if (state != 2) {
                            try {
                                try {
                                    this._actionWidgets
                                        .cacheWinTabList.first.activate(
                                            Meta.CURRENT_TIME
                                        );
                                } catch (e) { }
                                try {
                                    ui.from.raise();
                                } catch (e) { }
                                ui.into.activate(
                                    Meta.CURRENT_TIME
                                );
                            } catch (e) { }
                        }
                        let cache = this._actionWidgets.cacheWinTabList;
                        if (prv) {
                            cache.sel--;
                            if (cache.sel < 0) cache.sel = 0;
                        }
                        else {
                            cache.sel++;
                            if (cache.sel >= cache.wins.length) cache.sel = cache.wins.length - 1;
                        }

                        // Clear the UI cache so the next swipe recalculates from/into targets
                        this._actionWidgets.switchwin_next = null;
                        this._actionWidgets.switchwin_prev = null;

                        if (!ui.isBoundary) {
                            ui.from_ico?.remove_style_class_name("selected");
                            ui.into_ico?.add_style_class_name("selected");
                        }
                    }
                    else {
                        if (!ui.isBoundary) {
                            ui.from_ico?.add_style_class_name("selected");
                            ui.into_ico?.remove_style_class_name("selected");
                        }
                        if (state == 1) {
                            try {
                                ui.from.activate(Meta.CURRENT_TIME);
                            } catch (e) { }
                        }
                    }
                    ui.nclose = 0;
                    // Ease Restore
                    if (ui.isBoundary) {
                        try {
                            ui.from_actor.set_pivot_point(0, 0);
                            this._untrackActor(ui.from_actor);
                        } catch(e) {}
                        ui.from_actor = null;
                        ui.from = null;
                        ui = null;
                    } else {
                        try {
                            ui.from_actor.ease({
                                duration: Math.round(200 * progress),
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                                opacity: 255,
                                scale_x: 1,
                                scale_y: 1,
                                onStopped: () => {
                                    if (ui) {
                                        ui.from_actor.set_pivot_point(0, 0);
                                        this._untrackActor(ui.from_actor);
                                        ui.from_actor = null;
                                        ui.from = null;
                                        if (++ui.nclose == 2) {
                                            ui = null;
                                        }
                                    }
                                }
                            });
                        } catch (e) { }
                        try {
                            ui.into_actor.ease({
                                duration: Math.round(200 * progress),
                                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                                opacity: 255,
                                scale_x: 1,
                                scale_y: 1,
                                onStopped: () => {
                                    if (ui) {
                                        ui.into_actor.set_pivot_point(0, 0);
                                        this._untrackActor(ui.into_actor);
                                        ui.into_actor = null;
                                        ui.into = null;
                                        if (++ui.nclose == 2) {
                                            ui = null;
                                        }
                                    }
                                }
                            });
                        } catch (e) { }
                    }
                    this._actionWidgets[wid] = null;

                    // Clear cache after timeout
                    let me = this;
                    this._actionWidgets.resetWinlist = setTimeout(
                        function () {
                            const cache = me._actionWidgets
                                ?.cacheWinTabList;
                            cache?.actor?.aniRelease?.();
                            if (me._actionWidgets) {
                                me._actionWidgets.cacheWinTabList = null;
                                clearTimeout(
                                    me._actionWidgets.resetWinlist);
                                me._actionWidgets.resetWinlist = 0;
                            }
                        }, 500
                    );
                }
            } else if (state) {
                this._actionWidgets[wid] = ui = null;
            }
        }

        else if ((id == 6) || (id == 7)) {
            //
            // SEND WINDOW LEFT/RIGHT WORKSPACE
            //
            if (this._isOnOverview()) {
                return; // Ignore on overview
            }

            let prv = (id == 6);
            let wid = prv ? "movewin_left" : "movewin_right";
            let ui = this._actionWidgets[wid];
            let activeWin = null;

            // Init indicator
            if (!ui) {
                ui = -1;
                let isDynamic = this._isDynamicWorkspace();
                activeWin = this._getActionWindow();
                let inserted = 0;
                if (activeWin) {
                    let wsid = activeWin.get_workspace().index();
                    let tsid = wsid;
                    if (prv) {
                        if (isDynamic) {
                            if (wsid == 0) {
                                let wpl = activeWin.get_workspace().list_windows();
                                inserted = wpl.length;
                                if (inserted > 1) {
                                    // Check for blacklisted windows
                                    for (var i = 0; i < inserted; i++) {
                                        if (this._isWindowBlacklist(wpl[i])) {
                                            inserted--;
                                        }
                                    }
                                }
                                wsid = tsid = 1;
                            }
                        }
                        else {
                            if (wsid == 0) {
                                inserted = 1;
                            }
                        }
                        tsid--;
                    }
                    else {
                        if (!isDynamic && (wsid >=
                            global.workspace_manager.get_n_workspaces() - 1)) {
                            inserted = 1;
                        }
                        tsid++;
                    }
                    // Make sure move left from left-most workspace only
                    // triggered if other window is available in
                    // current workspace
                    if (inserted !== 1) {
                        if (inserted) {
                            this._insertWorkspace(0);
                        }
                        ui = {
                            confirmSwipe: () => { },
                            wm: this._workspaceAnimationController(),
                            win: activeWin,
                            wid: tsid,
                            sid: wsid,
                            ins: inserted,
                            stuck: false,
                        };
                        if (ui.wm) {
                            try {
                                activeWin.stick();
                                ui.stuck = true;
                                this._temporarilyStuckWindows.add(activeWin);
                                ui.wm._switchWorkspaceBegin(
                                    ui,
                                    global.display.get_primary_monitor()
                                );
                            }
                            catch (e) {
                                if (ui.stuck) {
                                    try {
                                        activeWin.unstick();
                                    }
                                    catch (e2) {
                                    }
                                    this._temporarilyStuckWindows.delete(activeWin);
                                    ui.stuck = false;
                                }
                                ui.wm = null;
                            }
                        }
                    }
                }
                this._actionWidgets[wid] = ui;
            }
            if (ui && ui != -1) {
                if (!state) {
                    if (ui.wm && !ui.animationBroken) {
                        try {
                            ui.wm._switchWorkspaceUpdate(
                                ui,
                                ui.sid + (prv ? -progress : progress)
                            );
                        }
                        catch (e) {
                            ui.animationBroken = true;
                        }
                    }
                }
                else {
                    if (ui.stuck) {
                        try {
                            ui.win.unstick();
                        }
                        catch (e) {
                        }
                        this._temporarilyStuckWindows.delete(ui.win);
                        ui.stuck = false;
                    }
                    if (ui.wm) {
                        try {
                            ui.wm._switchWorkspaceEnd(
                                ui, 350,
                                ui.sid + (prv ? -progress : progress)
                            );
                        }
                        catch (e) {
                            // Direct workspace changes below are the fallback.
                        }
                    }
                    if (progress > 0.5) {
                        const targetWorkspace =
                            global.workspace_manager.get_workspace_by_index(ui.wid);
                        if (targetWorkspace) {
                            ui.win.change_workspace(targetWorkspace);
                            targetWorkspace.activate(Meta.CURRENT_TIME);
                        }
                    }
                    else if (ui.ins) {
                        const rollbackIndex = ui.ins > 1 ? ui.sid : ui.wid;
                        const rollbackWorkspace =
                            global.workspace_manager.get_workspace_by_index(rollbackIndex);
                        if (rollbackWorkspace) {
                            ui.win.change_workspace(rollbackWorkspace);
                        }
                    }
                    ui.win.activate(Meta.CURRENT_TIME);
                    this._actionWidgets[wid] = ui = null;
                }
            } else if (state) {
                this._actionWidgets[wid] = ui = null;
            }
        }

        else if (id >= 8 && id <= 9) {
            //
            // BACK / FORWARD
            //
            if (this._isOnOverview()) {
                return; // Ignore on overview
            }

            const keyList = [
                Clutter.KEY_Back,
                Clutter.KEY_Forward
            ];
            let kid = id - 8;
            let activeWin = null;
            let kidw = kid ? 'btnforward' : 'btnback';
            let ui = this._actionWidgets[kidw];

            // Init indicator
            if (!ui) {
                activeWin = this._getActionWindow();
                if (this._isWindowBlacklist(activeWin)) {
                    activeWin = null;
                }
                if (activeWin) {
                    let uipar = activeWin.get_compositor_private();
                    if (uipar) {
                        let wrect = activeWin.get_frame_rect();
                        let uix = ((uipar.get_width() - wrect.width) / 2);
                        let uiy = (uipar.get_height() / 2) - 32;
                        if (kid) {
                            uix += wrect.width - 128;
                        }
                        else {
                            uix += 64;
                        }
                        ui = this._createUi(
                            'wgs-indicator-backforward',
                            uix,
                            uiy,
                            64, 64,
                            kid ? 'pan-end-symbolic.symbolic' :
                                'pan-start-symbolic.symbolic',
                            uipar
                        );
                        if (ui) {
                            ui.translation_x = kid ? -32 : 32;
                            ui.opacity = 0;
                        }
                        else {
                            ui = -1;
                        }
                        this._actionWidgets[kidw] = ui;
                    }
                    else {
                        this._actionWidgets[kidw] = -1;
                    }
                }
                else {
                    this._actionWidgets[kidw] = -1;
                }
            }

            // Execute Progress
            if (ui && ui != -1) {
                if (!state) {
                    if (kid) {
                        ui.translation_x = 32 - (32 * progress);
                    }
                    else {
                        ui.translation_x = (32 * progress) - 32;
                    }
                    ui.opacity = Math.round(255 * progress);
                }
                else {
                    // Action is executed
                    if (progress >= 1.0) {
                        this._sendKeyPress([keyList[kid]]);
                    }
                    ui.release();
                    this._actionWidgets[kidw] = ui = null;
                }
            } else if (state) {
                this._actionWidgets[kidw] = ui = null;
            }
        }
        else if (id >= 10 && id <= 17) {
            //
            // MEDIA & BRIGHTNESS
            //
            const keyList = [
                Clutter.KEY_MonBrightnessUp,
                Clutter.KEY_MonBrightnessDown,
                Clutter.KEY_AudioRaiseVolume,
                Clutter.KEY_AudioLowerVolume,
                Clutter.KEY_AudioMute,
                Clutter.KEY_AudioPlay,
                Clutter.KEY_AudioNext,
                Clutter.KEY_AudioPrev
            ];
            let wid = 'keys_' + id;
            let cid = 'keysn_' + id;
            let keyId = keyList[id - 10];
            let isRepeat = (id < 14);
            let kidw = 'keyaction_' + id;
            let ui = this._actionWidgets[kidw];

            if (isRepeat) {
                if (!state && (progress >= 1)) {
                    if (!this._keyRepeatInterval) {
                        this._actionWidgets[cid] = 0;
                        this._sendKeyPress([keyId]);
                        this._keyRepeatInterval = setInterval(
                            function (me, cid, keyId) {
                                if (me._actionWidgets[cid] >= 5) {
                                    me._sendKeyPress([keyId]);
                                }
                                else {
                                    me._actionWidgets[cid]++;
                                }
                            },
                            100,
                            this, cid, keyId
                        );
                    }
                }
                if (state) {
                    if (this._keyRepeatInterval) {
                        clearInterval(this._keyRepeatInterval);
                    }
                    this._keyRepeatInterval = 0;
                    this._actionWidgets[cid] = 0;
                }
            }
            else {
                if (!ui) {
                    const iconlist = [
                        'audio-volume-muted-symbolic',
                        'media-playback-start-symbolic',
                        'media-skip-forward-symbolic',
                        'media-skip-backward-symbolic'
                    ];
                    let display = global.display;
                    let mrect = display.get_monitor_geometry(
                        display.get_primary_monitor()
                    );
                    ui = this._createUi(
                        'wgs-indicator-keys',
                        mrect.x + (mrect.width / 2) - 64,
                        mrect.y + (mrect.height / 2) - 64,
                        128, 128,
                        iconlist[id - 14],
                        null
                    );
                    ui.opacity = 0;
                    ui.scale_x = ui.scale_y = 0;
                    this._actionWidgets[kidw] = ui;
                }

                // Execute Progress
                if (ui && ui != -1) {
                    if (!state) {
                        ui.scale_x = ui.scale_y = progress;
                        ui.opacity = Math.round(255 * progress);
                    }
                    else {
                        // Action is executed
                        if (progress >= 1.0) {
                            this._sendKeyPress([keyId]);
                        }
                        ui.aniRelease(progress);
                        this._actionWidgets[kidw] = ui = null;
                    }
                }
                else if (state) {
                    this._actionWidgets[kidw] = ui = null;
                }
            }

        }

        //
        // Non animated actions
        //
        else if (id == 18) {
            if (this._isOnOverview()) {
                // Ignore on overview
                return;
            }
            if (!state || progress < 1.0) {
                // Ignore if non end
                return;
            }
            // ALT+TAB
            this._sendKeyPress([Clutter.KEY_Alt_L, Clutter.KEY_Tab]);
        }
        else if (id == 19 || id == 20) {
            if (!state || progress < 1.0) {
                // Ignore if non end
                return;
            }
            if (id == 19) {
                Main.overview.show();
            }
            else {
                Main.overview.showApps();
            }
        }
        else if (id == 21) {
            if (!state || progress < 1.0) {
                // Ignore if non end
                return;
            }
            // Quick Settings (Super+S)
            if (typeof Main.wm?._toggleQuickSettings === 'function') {
                Main.wm._toggleQuickSettings();
            }
            else {
                this._sendKeyPress([
                    Clutter.KEY_Super_L, Clutter.KEY_S + _LCASE
                ]);
            }
        }
        else if (id == 22) {
            if (!state || progress < 1.0) {
                // Ignore if non end
                return;
            }
            // Notification (Super+V)
            if (typeof Main.wm?._toggleCalendar === 'function') {
                Main.wm._toggleCalendar();
            }
            else {
                this._sendKeyPress([
                    Clutter.KEY_Super_L, Clutter.KEY_V + _LCASE
                ]);
            }
        }
        else if (id == 23) {
            if (!state || progress < 1.0) {
                // Ignore if non end
                return;
            }
            // Run (Alt+F2)
            this._sendKeyPress([Clutter.KEY_Alt_L, Clutter.KEY_F2]);
        }
        else if (id == 24) {
            // Dedicated "maximize window" action.
            if (this._isOnOverview()) {
                return;
            }

            const key = 'maximize_action';
            let action = this._actionWidgets[key];
            let activeWin = action?.window || this._getActionWindow();
            if (!activeWin || this._isWindowBlacklist(activeWin)) {
                if (state) {
                    this._actionWidgets[key] = null;
                }
                return;
            }

            if (!state) {
                if (!action) {
                    action = { window: activeWin };
                    this._actionWidgets[key] = action;
                    const area = activeWin.get_work_area_current_monitor();
                    this._showPreview(area.x, area.y, area.width, area.height);
                }
                return;
            }

            // Direction detection already required crossing the gesture
            // trigger, so any positive progress on release is intentional.
            const shouldCommit = progress > 0;
            this._hidePreview();
            if (shouldCommit) {
                this._scheduleMaximize(activeWin);
            }
            this._actionWidgets[key] = null;
        }
        else if (id >= 50 && id <= 53) {
            //
            // Maximized, Fullscreen, Spap Etc.
            //
            let activeWin = this._getActionWindow();
            if (!activeWin || this._isOnOverview()) {
                return; // Ignore on overview & no active window
            }
            if (this._isWindowBlacklist(activeWin)) {
                return; // Ignore blacklisted
            }

            let winCanMax = activeWin.can_maximize();
            let winIsMaximized = this._getMaximizeFlags(activeWin);
            let winMaxed = this._isWindowMaximized(activeWin);
            if (this._isTiled(activeWin)) {
                winIsMaximized = Meta.MaximizeFlags.VERTICAL;
            }
            let winIsFullscreen = activeWin.is_fullscreen();
            let allowFullscreen = this._getEnableFullscreen();
            const windowActor = activeWin.get_compositor_private();
            let ui = 0; // find action id
            if (id < 53) {
                // Maximize
                if (winMaxed) {
                    if (winIsFullscreen) {
                        ui = 5; // un-fullscreen
                    }
                    else if (allowFullscreen) {
                        ui = 4; // fullscreen
                    }
                    else {
                        ui = 6; // if not allow fullscreen (restore)
                    }
                }
                else if (winCanMax) {
                    // 1. Max, 2. Snap Left, 3. Snap Right
                    ui = id - 49;
                }
            }
            else if (winIsFullscreen) {
                ui = 5; // un-fullscreen
            }
            else if (winIsMaximized) {
                ui = 6; // restore
            }
            let wid = "wmax_state" + ui;

            if (ui) {
                if (!state) {
                    if (ui == 4 && windowActor) {
                        // fullscreen preview
                        this._trackActor(windowActor);
                        windowActor.set_pivot_point(0.5, 1);
                        windowActor.scale_y =
                            1.0 + (progress * 0.025);
                    }
                    else if (ui >= 5 && windowActor) {
                        // un-fullscreen / restore preview
                        this._trackActor(windowActor);
                        windowActor.set_pivot_point(0.5, 1);
                        if (ui == 6) {
                            windowActor.scale_y = windowActor.scale_x =
                                1.0 - (progress * 0.04);
                        }
                        else {
                            windowActor.scale_y =
                                1.0 - (progress * 0.025);
                        }
                    }
                    else if (ui <= 3) {
                        if (!this._actionWidgets[wid]) {
                            if (this._actionWidgets.tilerHider) {
                                clearTimeout(this._actionWidgets.tilerHider);
                                this._actionWidgets.tilerHider = null;
                            }
                            let moarea = activeWin
                                .get_work_area_current_monitor();
                            if (ui == 1) {
                                // max
                                this._showPreview(
                                    moarea.x,
                                    moarea.y,
                                    moarea.width,
                                    moarea.height
                                );
                            }
                            else if (ui == 2) {
                                // snap left
                                this._showPreview(
                                    moarea.x,
                                    moarea.y,
                                    moarea.width / 2,
                                    moarea.height
                                );
                            }
                            else if (ui == 3) {
                                // snap right
                                this._showPreview(
                                    moarea.x
                                    + (moarea.width / 2),
                                    moarea.y,
                                    moarea.width / 2,
                                    moarea.height
                                );
                            }
                            this._actionWidgets[wid] = 1;
                        }
                    }
                }
                else {
                    if (ui <= 3) {
                        // max, snap
                        if (this._actionWidgets.tilerHider) {
                            clearTimeout(this._actionWidgets.tilerHider);
                            this._actionWidgets.tilerHider = null;
                        }
                        if (this._actionWidgets[wid] && (progress >= 0.35)) {
                            if (ui == 1) {
                                this._scheduleMaximize(activeWin);
                            }
                            else if (ui == 2) {
                                this._setSnapWindow(0);
                            }
                            else if (ui == 3) {
                                this._setSnapWindow(1);
                            }
                        }
                        this._actionWidgets.tilerHider = setTimeout(
                            function (me) {
                                me._hidePreview();
                                if (me._actionWidgets) {
                                    me._actionWidgets.tilerHider = null;
                                }
                            }, 100, this);
                        this._actionWidgets[wid] = 0;
                    }
                    else {
                        // Restore the preview transform when an actor exists.
                        if (windowActor) {
                            this._trackActor(windowActor);
                        }
                        windowActor?.ease({
                            duration: Math.round(200 * progress),
                            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                            scale_y: 1,
                            scale_x: 1,
                            onStopped: () => {
                                windowActor.set_pivot_point(0, 0);
                                this._untrackActor(windowActor);
                            }
                        });
                        if (progress >= 0.5) {
                            if (ui == 4) {
                                // fullscreen
                                activeWin.make_fullscreen();
                            }
                            else if (ui == 5) {
                                // un-fullscreen
                                activeWin.unmake_fullscreen();
                            }
                            else if (ui == 6) {
                                // restore
                                activeWin.unmaximize();
                                if (this._isTiled(activeWin)) {
                                    this._sendKeyPress([
                                        Clutter.KEY_Super_L, Clutter.KEY_Down
                                    ]);
                                }
                            }
                        }
                    }
                }
            }
        }
        //
        // End Of Actions
        //
    }
}

// Export Extension
export default class WindowGesturesExtension extends Extension {
    // Enable Extension
    enable() {
        console.log('Window Gestures V12: enabled');
        this.manager = new Manager(this);
    }

    // Disable Extension
    disable() {
        this.manager?.destroy();
        this.manager = null;
    }
}
