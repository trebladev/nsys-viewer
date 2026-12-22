import path from 'node:path'
export const ssh=process.platform==='win32'?path.join(process.env.SystemRoot||'C:/Windows','System32','OpenSSH','ssh.exe'):'ssh'
export const opt=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',
  '-o','ClearAllForwardings=yes','-o','ConnectTimeout=12','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=3']
