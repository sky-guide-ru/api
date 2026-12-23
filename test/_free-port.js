// Свободный порт от системы для тестов, которые запускают сервер отдельным процессом.
// Случайный номер из 39000–43000 иногда попадал в порт, уже занятый другим тестом или исходящим соединением.
import net from 'node:net';

export const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject);
  s.listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
