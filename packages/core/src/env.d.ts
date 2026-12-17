// импорт текстовых файлов сборщиком (Vite) в браузерной сборке
declare module "*.sql?raw" {
  const content: string;
  export default content;
}
