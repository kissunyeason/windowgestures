/* prefs.js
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

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import Gdk from 'gi://Gdk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import { PACKAGE_VERSION } from 'resource:///org/gnome/Shell/Extensions/js/misc/config.js';

export default class extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const GNOME_VER = parseFloat(PACKAGE_VERSION);
        const SUPPORT_PINCH = (GNOME_VER < 46)||(GNOME_VER>=48.2);
        const WEBSITE_LINK = "https://amarullz.com/";
        const PAYPAL_LINK = "https://paypal.me/amarullz";
        const GNU_SOFTWARE = '<span size="small">' +
            '本程序不含任何保修。\n' +
            '详见 <a href="https://gnu.org/licenses/old-licenses/gpl-2.0.html">' +
            'GNU 通用公共许可证第二版或更高版本</a>。' +
            '</span>';
        let isSwap = this.getSettings().get_boolean('three-finger');

        // 手势设置
        const gestures = new Adw.PreferencesGroup({ title: "手势" });
        const swapRow = this._createSwitch(
            gestures, "three-finger",
            "交换 3 指和 4 指手势",
            ""
        );
        this._createSwitch(
            gestures, "use-active-window",
            "使用活动窗口",
            "开启后，手势优先操控当前活动窗口；指针位于其边缘时仍可调整大小"
        );

        this._createSwitch(
            gestures, "taphold-move",
            "按住后拖动窗口",
            "按住后，在窗口内部拖动可移动，在窗口边缘拖动可调整大小"
        );


        // 功能设置
        const fn = new Adw.PreferencesGroup({ title: "可用功能" });
        if (SUPPORT_PINCH) {
            this._createSwitch(
                fn, "pinch-enable",
                "启用捏合手势",
                ""
            );
        }
        this._createSwitch(
            fn, "fn-resize",
            "启用调整窗口大小",
            ""
        );
        this._createSwitch(
            fn, "fn-move",
            "启用移动窗口",
            ""
        );
        this._createSwitch(
            fn, "fn-fullscreen",
            "启用全屏",
            ""
        );
        this._createSwitch(
            fn, "fn-maximized-snap",
            "启用顶部最大化吸附",
            ""
        );
        this._createSwitch(
            fn, "fn-move-snap",
            "启用左右半屏吸附",
            ""
        );

        // 动作列表
        const action_list = [
            "禁用",
            "最小化窗口",          // 1
            "关闭窗口",            // 2
            "显示桌面",            // 3

            "下一个窗口",          // 4
            "上一个窗口",          // 5

            "窗口移到左侧工作区",    // 6
            "窗口移到右侧工作区",    // 7

            "返回",                // 8
            "前进",                // 9
            "亮度增加",            // 10
            "亮度减少",            // 11
            "音量增加",            // 12
            "音量减少",            // 13
            "静音",                // 14
            "媒体播放",            // 15
            "下一首",              // 16
            "上一首",              // 17

            "Alt+Tab 切换",        // 18
            "概览",                // 19
            "应用程序网格",        // 20
            "快速设置",            // 21
            "通知",                // 22
            "运行 (Alt+F2)",       // 23
            "最大化窗口",          // 24

        ];

        const act1 = new Adw.PreferencesGroup({
            title: (isSwap ? "3" : "4") + " 指手势操作"
        });
        this._createCombo(act1, "swipe4-left",
            "左滑", "", action_list);
        this._createCombo(act1, "swipe4-right",
            "右滑", "", action_list);
        this._createCombo(act1, "swipe4-up",
            "上滑", "", action_list);
        this._createCombo(act1, "swipe4-updown",
            "下滑", "", action_list);

        const act2 = new Adw.PreferencesGroup({
            title: (isSwap ? "4" : "3") + " 指手势操作"
        });
        swapRow.connect('notify::active', row => {
            act1.title = (row.active ? "3" : "4") + " 指手势操作";
            act2.title = (row.active ? "4" : "3") + " 指手势操作";
        });
        this._createCombo(act2, "swipe3-down",
            "下滑", "", action_list);
        this._createCombo(act2, "swipe3-up",
            "上滑", "", action_list);
        this._createCombo(act2, "swipe3-left",
            "左滑", "", action_list);
        this._createCombo(act2, "swipe3-right",
            "右滑", "", action_list);

        var act3 = null;
        if (SUPPORT_PINCH) {
            act3 = new Adw.PreferencesGroup({ title: "捏合动作" });
            this._createCombo(act3, "pinch3-in",
                "三指捏合", "", action_list);
            this._createCombo(act3, "pinch3-out",
                "三指张开", "", action_list);
            this._createCombo(act3, "pinch4-in",
                "四指捏合", "", action_list);
            this._createCombo(act3, "pinch4-out",
                "四指张开", "", action_list);
        }


        // 界面设置
        const ui = new Adw.PreferencesGroup({ title: "用户界面" });
        this._createCombo(ui, "ui-theme",
            "界面配色方案", "", [
            "跟随系统", "浅色", "深色"
        ]);
        this._createCombo(ui, "winswitch-position",
            "窗口切换界面位置", "", [
            "顶部", "中间", "底部"
        ]);


        // 微调设置
        const tweaks = new Adw.PreferencesGroup({ title: "微调" });
        this._createSpin(tweaks, "edge-size",
            "调整大小的边缘检测区域",
            "从窗口边缘起算、用于判定调整大小操作的像素数量",
            16, 96, 4);
        this._createSpin(tweaks, "top-edge-size",
            "标题栏区域大小",
            "从窗口顶部起算、用于判定移动操作的像素数量",
            16, 96, 4);
        this._createSpin(tweaks, "gesture-threshold",
            "手势阈值",
            "",
            16, 64, 4);
        this._createSpin(tweaks, "gesture-cancel-threshold",
            "手势取消阈值",
            "",
            4, 32, 1);
        this._createSpin(tweaks, "gesture-acceleration",
            "手势加速度",
            "",
            10, 25, 1);
        if (SUPPORT_PINCH) {
            this._createSpin(tweaks, "pinch-in-scale",
                "捏合缩放目标",
                "",
                30, 80, 5);
            this._createSpin(tweaks, "pinch-out-scale",
                "张开缩放目标",
                "",
                120, 200, 5);
        }


        // 关于
        const about = new Adw.PreferencesGroup({ title: "关于" });
        const aboutVersion = new Adw.ActionRow({
            title: 'Window Gestures 版本',
        });
        aboutVersion.add_suffix(new Gtk.Label({
            label: this.metadata.version.toString(),
            css_classes: ['dim-label'],
        }));
        about.add(aboutVersion);

        const gnomeVersion = new Adw.ActionRow({
            title: 'Gnome 版本',
        });
        gnomeVersion.add_suffix(new Gtk.Label({
            label: PACKAGE_VERSION,
            css_classes: ['dim-label'],
        }));
        about.add(gnomeVersion);

        const githubRow = this._createLinkRow(window, '源代码 (GitHub)', this.metadata.url);
        about.add(githubRow);
        const websiteRow = this._createLinkRow(window, '访问网站', WEBSITE_LINK);
        about.add(websiteRow);
        const donateRow = this._createLinkRow(window, '通过 PayPal 捐赠', PAYPAL_LINK);
        about.add(donateRow);

        // GNU
        const gnuSoftwareGroup = new Adw.PreferencesGroup();
        const gnuSofwareLabel = new Gtk.Label({
            label: GNU_SOFTWARE,
            use_markup: true,
            justify: Gtk.Justification.CENTER,
        });
        const gnuSofwareLabelBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            valign: Gtk.Align.END,
            vexpand: true,
        });
        gnuSofwareLabelBox.append(gnuSofwareLabel);
        gnuSoftwareGroup.add(gnuSofwareLabelBox);

        const page = new Adw.PreferencesPage();
        page.add(gestures);
        page.add(act1);
        page.add(act2);
        if (SUPPORT_PINCH && act3) {
            page.add(act3);
        }
        page.add(fn);
        page.add(ui);
        page.add(tweaks);
        page.add(about);
        page.add(gnuSoftwareGroup);
        window.add(page);
    }

    /* Create Switch Config */
    _createSwitch(parent, bind, title, subtitle) {
        const el = new Adw.SwitchRow({
            title: title,
            subtitle: subtitle
        });
        parent.add(el);
        this.getSettings().bind(
            bind, el, 'active', Gio.SettingsBindFlags.DEFAULT);
        return el;
    }

    /* Create Switch Config */
    _createSpin(parent, bind, title, subtitle, min, max, inc) {
        const el = new Adw.SpinRow({
            title: title,
            subtitle: subtitle,
            adjustment: new Gtk.Adjustment({
                lower: min,
                upper: max,
                step_increment: inc
            })
        });
        parent.add(el);
        this.getSettings().bind(
            bind, el, 'value', Gio.SettingsBindFlags.DEFAULT);
    }

    /* Create Combo Row */
    _createCombo(parent, bind, title, subtitle, items) {
        const itemStr = new Gtk.StringList();
        for (var i = 0; i < items.length; i++) {
            itemStr.append(items[i]);
        }
        const current = this.getSettings().get_int(bind);
        const selected = Math.max(0, Math.min(current, items.length - 1));
        if (selected !== current) {
            this.getSettings().set_int(bind, selected);
        }
        const comboRow = new Adw.ComboRow({
            title: title,
            subtitle: subtitle,
            model: itemStr,
            selected,
        });
        comboRow.connect('notify::selected', widget => {
            this.getSettings().set_int(bind, widget.selected);
        });
        parent.add(comboRow);
    }

    /* Create Link */
    _createLinkRow(window, label_row, uri) {
        const image = new Gtk.Image({
            icon_name: 'adw-external-link-symbolic',
            valign: Gtk.Align.CENTER,
        });
        const linkRow = new Adw.ActionRow({
            title: label_row,
            activatable: true,
        });
        linkRow.connect('activated', () => {
            Gtk.show_uri(window, uri, Gdk.CURRENT_TIME);
        });
        linkRow.add_suffix(image);
        return linkRow;
    }
}