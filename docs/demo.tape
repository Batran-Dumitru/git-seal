# Records docs/terminal.mp4 from one live 1Claw run: vhs docs/demo.tape (from the repo root).
# The published docs/demo.mp4 wraps this clip in an animated intro and outro with music.
Output docs/terminal.mp4
Set Shell bash
Set FontSize 18
Set Width 1280
Set Height 720
Set Padding 28
Set Margin 24
Set MarginFill "#d79921"
Set BorderRadius 10
Set WindowBar RingsRight
Set WindowBarSize 36
Set TypingSpeed 22ms
Set Theme "Gruvbox Light"
Set WaitPattern /build \$$/

Hide
Type "export PS1='\[\e[1;33m\]build\[\e[0m\] \$ ' && . docs/setup.sh && clear" Enter
Wait@20s
Show
Type "# 01 goal: prod.env in git, readable only by people I allow" Enter
Type "git-seal init shop && git-seal add '*.env'" Enter
Wait@30s
Type "echo 'DB_URL=postgres://shop:not-a-real-password@db' > prod.env" Enter
Type "git add . && git commit -qm 'add config' && git-seal status" Enter
Wait@30s
Sleep 1500ms
Type "# 02 this is what everyone else gets when they clone" Enter
Type "git clone -q . ../teammate && cd ../teammate && xxd prod.env | head -4" Enter
Wait@30s
Sleep 3s
Type "# 03 a teammate's agent, with its own 1Claw key and one read policy" Enter
Type "GIT_SEAL_ENV=$TEAMMATE git-seal init shop" Enter
Wait@30s
Type "cat prod.env" Enter
Wait@10s
Sleep 4s
