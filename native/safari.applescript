on run argv
    set op to item 1 of argv
    with timeout of 25 seconds
        tell application "/Applications/Safari.app"
            if op is "open" then
                set wantHidden to (count of argv) > 2 and item 3 of argv is "hidden"
                -- A hidden work window left from before (for example across a service restart) is reused, never stacked up.
                -- Only this service hides windows, so an invisible window on that site is always ours.
                if wantHidden then
                    repeat with w in windows
                        try
                            if (visible of w) is false and (URL of tab 1 of w) starts with (item 2 of argv) then return id of w
                        end try
                    end repeat
                end if
                -- The new window is not reliably the front one, so identify it by comparing window ids.
                set beforeIds to id of every window
                make new document with properties {URL:item 2 of argv}
                repeat 20 times
                    repeat with w in windows
                        if beforeIds does not contain (id of w) then
                            -- Read the id first: hiding reorders the window list, so w would then point at another window.
                            set newId to id of w
                            -- Work windows that need no rendering (Weibo requests) are hidden: not on screen, not in the Dock.
                            if wantHidden then set visible of window id newId to false
                            return newId
                        end if
                    end repeat
                    delay 0.1
                end repeat
                error "无法确认新建的 Safari 窗口"
            end if
            set wid to (item 2 of argv) as integer
            if not (exists window id wid) then error "Safari 读取窗口已关闭"
            set win to window id wid
            -- The service only ever uses the window's first tab; tabs the user opened there are left alone.
            set tabRef to tab 1 of win
            set addr to URL of tabRef
            set hostPrefix to "https://" & (item 3 of argv) & "/"
            if addr does not start with hostPrefix then error "Safari 地址已改变，请确认登录状态后重试。"
            if op is "close" then
                if (count of tabs of win) > 1 then
                    close tabRef
                else
                    close win
                end if
            else if op is "navigate" then
                set URL of tabRef to item 4 of argv
            else if op is "run" then
                return do JavaScript (item 4 of argv) in tabRef
            else if op is "runfile" then
                set scriptText to read (POSIX file (item 4 of argv)) as «class utf8»
                return do JavaScript scriptText in tabRef
            end if
        end tell
    end timeout
end run
