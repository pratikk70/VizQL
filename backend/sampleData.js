/**
 * Sample In-Memory Dataset
 * Provides realistic test tables for the query engine.
 *
 * Tables:
 *   - employees    (id, name, age, department_id, salary, city)
 *   - departments  (id, name, budget, location)
 *   - projects     (id, name, department_id, status, budget)
 *   - sales        (id, employee_id, amount, year, product)
 */

const employees = [
  { id: 1,  name: 'Alice Chen',     age: 29, department_id: 1, salary: 95000, city: 'New York' },
  { id: 2,  name: 'Bob Martinez',   age: 34, department_id: 2, salary: 82000, city: 'Chicago' },
  { id: 3,  name: 'Carol White',    age: 27, department_id: 1, salary: 78000, city: 'New York' },
  { id: 4,  name: 'David Kim',      age: 41, department_id: 3, salary: 120000, city: 'Seattle' },
  { id: 5,  name: 'Eve Johnson',    age: 31, department_id: 2, salary: 88000, city: 'Chicago' },
  { id: 6,  name: 'Frank Brown',    age: 25, department_id: 4, salary: 67000, city: 'Austin' },
  { id: 7,  name: 'Grace Lee',      age: 38, department_id: 1, salary: 105000, city: 'New York' },
  { id: 8,  name: 'Henry Wilson',   age: 22, department_id: 5, salary: 55000, city: 'Boston' },
  { id: 9,  name: 'Iris Taylor',    age: 45, department_id: 3, salary: 135000, city: 'Seattle' },
  { id: 10, name: 'Jack Anderson',  age: 33, department_id: 2, salary: 91000, city: 'Chicago' },
  { id: 11, name: 'Karen Thomas',   age: 28, department_id: 4, salary: 72000, city: 'Austin' },
  { id: 12, name: 'Leo Jackson',    age: 36, department_id: 1, salary: 98000, city: 'New York' },
  { id: 13, name: 'Mia Harris',     age: 30, department_id: 5, salary: 61000, city: 'Boston' },
  { id: 14, name: 'Noah Martin',    age: 43, department_id: 3, salary: 142000, city: 'Seattle' },
  { id: 15, name: 'Olivia Garcia',  age: 26, department_id: 2, salary: 76000, city: 'Chicago' },
];

const departments = [
  { id: 1, name: 'Engineering',  budget: 5000000, location: 'New York' },
  { id: 2, name: 'Marketing',    budget: 2000000, location: 'Chicago' },
  { id: 3, name: 'Executive',    budget: 8000000, location: 'Seattle' },
  { id: 4, name: 'Design',       budget: 1500000, location: 'Austin' },
  { id: 5, name: 'Support',      budget: 1000000, location: 'Boston' },
];

const projects = [
  { id: 1, name: 'Project Alpha',   department_id: 1, status: 'active',    budget: 500000 },
  { id: 2, name: 'Project Beta',    department_id: 1, status: 'active',    budget: 750000 },
  { id: 3, name: 'Campaign Spring', department_id: 2, status: 'completed', budget: 200000 },
  { id: 4, name: 'Redesign Portal', department_id: 4, status: 'active',    budget: 350000 },
  { id: 5, name: 'Support Tooling', department_id: 5, status: 'paused',    budget: 150000 },
  { id: 6, name: 'Platform V3',     department_id: 1, status: 'active',    budget: 1200000 },
  { id: 7, name: 'Board Strategy',  department_id: 3, status: 'active',    budget: 300000 },
];

const sales = [
  { id: 1,  employee_id: 1,  amount: 12500, year: 2023, product: 'Enterprise' },
  { id: 2,  employee_id: 2,  amount: 8900,  year: 2023, product: 'Starter' },
  { id: 3,  employee_id: 5,  amount: 21000, year: 2023, product: 'Enterprise' },
  { id: 4,  employee_id: 10, amount: 15600, year: 2023, product: 'Pro' },
  { id: 5,  employee_id: 15, amount: 9200,  year: 2023, product: 'Starter' },
  { id: 6,  employee_id: 1,  amount: 18000, year: 2024, product: 'Enterprise' },
  { id: 7,  employee_id: 5,  amount: 24500, year: 2024, product: 'Enterprise' },
  { id: 8,  employee_id: 10, amount: 11000, year: 2024, product: 'Pro' },
  { id: 9,  employee_id: 2,  amount: 7800,  year: 2024, product: 'Starter' },
  { id: 10, employee_id: 15, amount: 13200, year: 2024, product: 'Pro' },
];

/** Schema metadata used by the planner for cost estimation */
const schemaMetadata = {
  employees: {
    columns: ['id', 'name', 'age', 'department_id', 'salary', 'city'],
    rowCount: employees.length,
    primaryKey: 'id',
  },
  departments: {
    columns: ['id', 'name', 'budget', 'location'],
    rowCount: departments.length,
    primaryKey: 'id',
  },
  projects: {
    columns: ['id', 'name', 'department_id', 'status', 'budget'],
    rowCount: projects.length,
    primaryKey: 'id',
  },
  sales: {
    columns: ['id', 'employee_id', 'amount', 'year', 'product'],
    rowCount: sales.length,
    primaryKey: 'id',
  },
};

/** Map of tableName → row array (used by executor) */
const tableStore = { employees, departments, projects, sales };

/** Example queries for the frontend demo dropdown */
const exampleQueries = [
  {
    label: 'Simple Scan with Filter',
    sql: 'SELECT * FROM employees WHERE age > 30',
  },
  {
    label: 'JOIN employees ↔ departments',
    sql: 'SELECT employees.name, departments.name FROM employees JOIN departments ON employees.department_id = departments.id WHERE employees.salary > 80000',
  },
  {
    label: 'Multi-table JOIN with WHERE',
    sql: 'SELECT employees.name, projects.name FROM employees JOIN projects ON employees.department_id = projects.department_id WHERE projects.status = \'active\'',
  },
  {
    label: 'Sales JOIN with employees',
    sql: 'SELECT employees.name, sales.amount, sales.product FROM sales JOIN employees ON sales.employee_id = employees.id WHERE sales.year = 2024',
  },
  {
    label: 'High earners in Engineering',
    sql: 'SELECT employees.name, employees.salary FROM employees JOIN departments ON employees.department_id = departments.id WHERE departments.name = \'Engineering\' AND employees.salary > 90000',
  },
];

module.exports = { tableStore, schemaMetadata, exampleQueries };